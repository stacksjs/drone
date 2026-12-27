"""Picamera2 hardware bridge only. All association and selection policy is TypeScript."""
import base64
import contextlib
import ctypes
import json
import math
import os
import select
import signal
import sys
import time
import uuid

MODEL = "/usr/share/imx500-models/imx500_network_ssd_mobilenetv2_fpnlite_320x320_pp.rpk"
WIDTH, HEIGHT = 640, 480


def person_detections(outputs, camera, imx500, metadata, intrinsics):
    """The bundled SSD postprocessed model emits boxes, scores and COCO class indices."""
    if len(outputs) < 3 or len(outputs[0]) < 1 or len(outputs[1]) < 1 or len(outputs[2]) < 1:
        raise ValueError("Expected postprocessed SSD boxes, scores and classes")
    boxes, scores, classes = outputs[0][0], outputs[1][0], outputs[2][0]
    if not (len(boxes) == len(scores) == len(classes)):
        raise ValueError("Detection tensor lengths disagree")
    if len(boxes) > 256:
        raise ValueError("Too many raw detections from model")
    divisor = None
    if intrinsics and intrinsics.bbox_normalization:
        input_width, input_height = imx500.get_input_size()
        input_width, input_height = float(input_width), float(input_height)
        if not (math.isfinite(input_width) and math.isfinite(input_height) and input_width > 0 and input_height > 0):
            raise ValueError("Invalid IMX500 input size")
        divisor = [input_width, input_height, input_width, input_height] if intrinsics.bbox_order == "xy" else [input_height, input_width, input_height, input_width]
    result = []
    for box, score, category in zip(boxes, scores, classes):
        score, category = float(score), float(category)
        if not math.isfinite(score) or not math.isfinite(category):
            raise ValueError("Non-finite inference")
        if category != 0 or score < 0.5:
            continue
        coords = [float(value) for value in box]
        if len(coords) != 4 or not all(math.isfinite(value) for value in coords) or score > 1:
            raise ValueError("Invalid detection")
        if divisor is not None:
            coords = [value / scale for value, scale in zip(coords, divisor)]
        if intrinsics and intrinsics.bbox_order == "xy":
            coords = [coords[1], coords[0], coords[3], coords[2]]
        rect = imx500.convert_inference_coords(tuple(coords), metadata, camera)
        if hasattr(rect, "x"):
            rect = (rect.x, rect.y, rect.width, rect.height)
        x, y, width, height = [float(value) for value in rect]
        if not all(math.isfinite(value) for value in (x, y, width, height)):
            raise ValueError("Invalid mapped detection")
        x0, y0 = max(0, min(1, x / WIDTH)), max(0, min(1, y / HEIGHT))
        x1, y1 = max(0, min(1, (x + width) / WIDTH)), max(0, min(1, (y + height) / HEIGHT))
        if x1 > x0 and y1 > y0:
            result.append({"label": "person", "confidence": score, "box": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0}})
    if len(result) > 32:
        raise ValueError("Too many detections for bounded tracking")
    return result


def payload_command(value, session, boot_id, previous_sequence, now_ms):
    """Bounded local capture protocol. No bus/actuator command or output pathname is accepted."""
    if (not isinstance(value, dict) or value.get("version") != 1 or value.get("kind") != "capture"
            or value.get("sessionId") != session or value.get("bootId") != boot_id):
        raise ValueError("Capture scope invalid")
    sequence = value.get("sequence")
    start, deadline = value.get("notBeforeMonotonicMs"), value.get("deadlineMonotonicMs")
    if (type(sequence) is not int or sequence <= previous_sequence or sequence > 0xFFFFFFFF
            or not all(type(v) in (int, float) and math.isfinite(v) for v in (start, deadline, now_ms))
            or start < 0 or start > now_ms + 5 or deadline <= now_ms or deadline > start + 2000):
        raise ValueError("Capture sequence/deadline invalid")
    return sequence, start, deadline


def payload_timestamp(metadata, boot_ns, mono_before_ns, mono_after_ns, not_before_ms):
    """Map libcamera first-row BOOTTIME to MONOTONIC; this is not sensor timing calibration."""
    sensor_ns, exposure_us = metadata.get("SensorTimestamp"), metadata.get("ExposureTime")
    if (type(sensor_ns) is not int or type(exposure_us) not in (int, float)
            or not math.isfinite(exposure_us) or not 0 <= exposure_us <= 1000000
            or mono_after_ns < mono_before_ns
            or not 0 <= boot_ns - sensor_ns <= int(exposure_us * 1000) + 500000000):
        raise ValueError("Capture timestamp/exposure invalid")
    uncertainty_ms = (mono_after_ns - mono_before_ns) / 2000000
    if uncertainty_ms > 5:
        raise ValueError("Capture clock sampling uncertainty too large")
    captured_ms = ((sensor_ns - boot_ns + mono_before_ns) * 2 + (mono_after_ns - mono_before_ns)) / 2000000
    # SensorTimestamp is start-of-exposure of the first row; reject pre-trigger exposure.
    if captured_ms - uncertainty_ms < not_before_ms:
        return None
    return captured_ms, uncertainty_ms, exposure_us


_payload_running = True


def _stdin_selectable():
    try:
        fd = sys.stdin.buffer.fileno()
        select.select([fd], [], [], 0)
        return fd
    except Exception:
        return None


def _encode_main_jpeg(cv2, request, quality, size, mapped_array_cls=None):
    """Prefer zero-copy MappedArray when Picamera2 provides an unpadded or sliceable 3-channel RGB view."""
    width, height = size
    if mapped_array_cls is not None:
        with mapped_array_cls(request, "main") as mapped:
            arr = mapped.array
            shape = getattr(arr, "shape", None)
            if isinstance(shape, tuple) and len(shape) == 3 and shape[0] >= height and shape[1] >= width and shape[2] == 3:
                view = arr[:height, :width, :] if (shape[0] != height or shape[1] != width) else arr
                return cv2.imencode(".jpg", view, [cv2.IMWRITE_JPEG_QUALITY, quality])
    return cv2.imencode(".jpg", request.make_array("main"), [cv2.IMWRITE_JPEG_QUALITY, quality])


def _read_command_line(stdin_fd, pending):
    """Read one newline-terminated command without mixing select() with buffered stdio."""
    if stdin_fd is None:
        return sys.stdin.buffer.readline(4097)
    while _payload_running:
        nl = pending.find(b"\n")
        if nl >= 0:
            if nl >= 4096:
                raise ValueError("Capture command exceeds packet budget")
            line = bytes(pending[:nl + 1])
            del pending[:nl + 1]
            return line
        if len(pending) > 4096:
            raise ValueError("Capture command exceeds packet budget")
        readable, _, _ = select.select([stdin_fd], [], [], 0.1)
        if not readable:
            continue
        try:
            chunk = os.read(stdin_fd, 4096)
        except BlockingIOError:
            continue
        if not chunk:
            if pending:
                line = bytes(pending)
                pending.clear()
                return line
            return b""
        pending.extend(chunk)
    return b""


def payload_main(session, full_still=False):
    """Exclusive still acquisition for the Pi AI Camera, without an inference model."""
    global _payload_running
    _payload_running = True
    if not session or len(session) > 128 or not all(c.isascii() and (c.isalnum() or c in "_-") for c in session):
        raise ValueError("Invalid payload session")
    with contextlib.redirect_stdout(sys.stderr):
        import cv2
        import picamera2 as picamera2_mod
        Picamera2 = picamera2_mod.Picamera2
        mapped_array_cls = getattr(picamera2_mod, "MappedArray", None)
        cameras = [c for c in Picamera2.global_camera_info() if c.get("Model", "").lower() == "imx500"]
        if len(cameras) != 1:
            raise RuntimeError("Select exactly one connected IMX500; stop the tracking worker first")
        info = cameras[0]
        camera = Picamera2(info["Num"])
    boot_id, sequence, sync_sequence, sync_attempt = uuid.uuid4().hex, 0, 0, 0
    started = False
    try:
        with contextlib.redirect_stdout(sys.stderr):
            size = (4056, 3040) if full_still else (WIDTH, HEIGHT)
            main = {"size": size, "format": "RGB888"}
            if full_still:
                config = camera.create_still_configuration(main=main, raw={"size": size},
                    controls={"FrameRate": 10}, buffer_count=2, queue=False)
            else:
                config = camera.create_preview_configuration(main=main, controls={"FrameRate": 15}, buffer_count=4)
            camera.start(config, show_preview=False)
            started = True
            negotiated = camera.camera_configuration()
            stream = negotiated.get("main")
            if not isinstance(stream, dict) or stream.get("size") != size or stream.get("format") != "RGB888":
                raise RuntimeError("Expected IMX500 main stream %dx%d RGB888" % size)
            raw = negotiated.get("raw")
            if full_still and (not isinstance(raw, dict) or raw.get("size") != size):
                raise RuntimeError("Expected IMX500 raw stream 4056x3040")
        hello = {"version": 1, "kind": "hello", "sessionId": session, "bootId": boot_id, "deviceId": str(info["Id"]), "model": "imx500", "evidence": "hardware", "width": size[0], "height": size[1]}
        print(json.dumps(hello, allow_nan=False), flush=True)
        stdin_fd = _stdin_selectable()
        pending_stdin = bytearray()
        if stdin_fd is not None:
            os.set_blocking(stdin_fd, False)
        while _payload_running:
            line = _read_command_line(stdin_fd, pending_stdin)
            if not line:
                break
            if len(line) > 4096 or not line.endswith(b"\n"):
                raise ValueError("Capture command exceeds packet budget")
            value = json.loads(line)
            if isinstance(value, dict) and value.get("kind") == "sync":
                seq, attempt = value.get("sequence"), value.get("attempt")
                # A slow clock reading may be repeated, but only before its capture is triggered.
                if (value.get("version") != 1 or value.get("sessionId") != session or value.get("bootId") != boot_id
                        or type(seq) is not int or not sequence < seq <= 0xFFFFFFFF or type(attempt) is not int or not 1 <= attempt <= 4
                        or not ((seq > sync_sequence and attempt == 1) or (seq == sync_sequence and attempt == sync_attempt + 1))):
                    raise ValueError("Invalid/replayed clock sync")
                sync_sequence, sync_attempt = seq, attempt
                print(json.dumps({"version": 1, "kind": "sync", "sessionId": session, "bootId": boot_id,
                                  "sequence": seq, "attempt": attempt, "monotonicMs": time.monotonic_ns() / 1000000}), flush=True)
                continue
            if not isinstance(value, dict) or value.get("sequence") != sync_sequence:
                raise ValueError("Capture requires fresh clock synchronization")
            sequence, start_ms, deadline_ms = payload_command(value, session, boot_id, sequence, time.monotonic_ns() / 1000000)
            in_flight = True
            job = None
            while _payload_running:
                remaining_s = (deadline_ms - time.monotonic_ns() / 1000000) / 1000
                if remaining_s <= 0:
                    raise TimeoutError("Capture deadline expired")
                if job is None:
                    job = camera.capture_request(wait=False)
                try:
                    request = camera.wait(job, timeout=min(0.25, remaining_s))
                except TimeoutError:
                    continue
                job = None
                if request is None:
                    raise TimeoutError("Camera capture request returned empty")
                try:
                    metadata = request.get_metadata()
                    mono_before = time.monotonic_ns()
                    boot_ns = time.clock_gettime_ns(time.CLOCK_BOOTTIME)
                    mono_after = time.monotonic_ns()
                    timing = payload_timestamp(metadata, boot_ns, mono_before, mono_after, start_ms)
                    if timing is None:
                        continue
                    with contextlib.redirect_stdout(sys.stderr):
                        ok, jpeg = _encode_main_jpeg(cv2, request, 85, size, mapped_array_cls)
                    if not ok or len(jpeg) > (8388608 if full_still else 524288):
                        raise ValueError("Capture encoding failed or exceeded image budget")
                    acknowledged_ms = time.monotonic_ns() / 1000000
                    if acknowledged_ms >= deadline_ms:
                        raise TimeoutError("Capture encoding/ACK exceeded deadline")
                    packet = {"version": 1, "kind": "capture", "sessionId": session, "bootId": boot_id, "sequence": sequence, "capturedMonotonicMs": timing[0], "clockUncertaintyMs": timing[1], "exposureTimeUs": timing[2], "acknowledgedMonotonicMs": acknowledged_ms, "width": size[0], "height": size[1], "jpeg": base64.b64encode(jpeg).decode("ascii")}
                    print(json.dumps(packet, allow_nan=False, separators=(",", ":")), flush=True)
                    in_flight = False
                    break
                finally:
                    request.release()
            if in_flight:
                raise SystemExit(1)
    finally:
        exc_active = sys.exc_info()[0] is not None
        with contextlib.redirect_stdout(sys.stderr):
            # Numeric capture_request timeouts leave a queued SDK job. Cancel it before stop.
            try:
                if started:
                    camera.cancel_all_and_flush()
            except Exception:
                if not exc_active:
                    raise
            finally:
                try:
                    if started:
                        camera.stop()
                except Exception:
                    if not exc_active:
                        raise
                finally:
                    try:
                        camera.close()
                    except Exception:
                        if not exc_active:
                            raise


_inference_running = True


def _parse_expected_parent_pid(argv):
    if "--parent-pid" not in argv:
        return None
    idx = argv.index("--parent-pid")
    if idx + 1 >= len(argv):
        raise ValueError("Missing value for --parent-pid")
    raw = argv[idx + 1]
    if not (raw.isascii() and raw.isdigit()):
        raise ValueError("Invalid --parent-pid")
    pid = int(raw)
    if pid <= 1:
        raise ValueError("Invalid --parent-pid")
    return pid


def main():
    global _inference_running
    # Do not leave a camera process holding the device after its Bun parent dies.
    if sys.platform == "linux":
        expected_parent = _parse_expected_parent_pid(sys.argv)
        parent = os.getppid()
        if parent <= 1 or (expected_parent is not None and parent != expected_parent):
            raise RuntimeError("Camera worker parent process already exited")
        libc = ctypes.CDLL(None, use_errno=True)
        libc.prctl.argtypes = [ctypes.c_int, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong]
        libc.prctl.restype = ctypes.c_int
        if libc.prctl(1, signal.SIGKILL, 0, 0, 0) != 0 or os.getppid() != parent:
            raise RuntimeError("Unable to establish camera worker parent-death handling")
    if "--payload" in sys.argv:
        session_idx = sys.argv.index("--session") if "--session" in sys.argv else -1
        if session_idx < 0 or session_idx + 1 >= len(sys.argv):
            raise ValueError("Payload session missing")
        def stop_payload(_signal, _frame):
            global _payload_running
            _payload_running = False
        signal.signal(signal.SIGTERM, stop_payload)
        signal.signal(signal.SIGINT, stop_payload)
        payload_main(sys.argv[session_idx + 1], "--full-still" in sys.argv)
        return
    # Install termination handlers before multi-second IMX500 firmware upload and camera.start().
    _inference_running = True

    def stop_inference(_signal, _frame):
        global _inference_running
        _inference_running = False

    signal.signal(signal.SIGINT, stop_inference)
    signal.signal(signal.SIGTERM, stop_inference)
    # Vendor diagnostics must not contaminate the bounded NDJSON protocol on stdout.
    with contextlib.redirect_stdout(sys.stderr):
        import cv2
        import picamera2 as picamera2_mod
        Picamera2 = picamera2_mod.Picamera2
        mapped_array_cls = getattr(picamera2_mod, "MappedArray", None)
        from picamera2.devices import IMX500
        from picamera2.devices.imx500.imx500 import CnnOutputTensorInfoExported
        if (ctypes.sizeof(CnnOutputTensorInfoExported) != 712
                or CnnOutputTensorInfoExported.frameCount.offset != 708
                or CnnOutputTensorInfoExported.frameCount.size != 1):
            raise ValueError("Unsupported Picamera2 inference counter layout")
        if not _inference_running:
            return
        imx500 = IMX500(MODEL)
        intrinsics = imx500.network_intrinsics
        if (not intrinsics or intrinsics.task != "object detection" or intrinsics.postprocess not in (None, "")
                or not intrinsics.labels or intrinsics.labels[0] != "person" or imx500.get_input_size() != (320, 320)):
            raise ValueError("Unsupported network output contract; use the documented SSD model")
        if not _inference_running:
            return
        camera = Picamera2(imx500.camera_num)
    started = [False]
    try:
        if _inference_running:
            run_inference(camera, imx500, intrinsics, CnnOutputTensorInfoExported, cv2, started, mapped_array_cls)
    finally:
        exc_active = sys.exc_info()[0] is not None
        with contextlib.redirect_stdout(sys.stderr):
            try:
                if started[0]:
                    camera.cancel_all_and_flush()
            except Exception:
                if not exc_active:
                    raise
            finally:
                try:
                    if started[0]:
                        camera.stop()
                except Exception:
                    if not exc_active:
                        raise
                finally:
                    try:
                        camera.close()
                    except Exception:
                        if not exc_active:
                            raise


def run_inference(camera, imx500, intrinsics, tensor_info, cv2, started=None, mapped_array_cls=None):
    global _inference_running
    with contextlib.redirect_stdout(sys.stderr):
        config = camera.create_preview_configuration(main={"size": (WIDTH, HEIGHT), "format": "RGB888"}, controls={"FrameRate": 15}, buffer_count=4)
        camera.start(config, show_preview=False)
        if started is not None:
            started[0] = True
        negotiated = camera.camera_configuration()
        stream = negotiated.get("main") if isinstance(negotiated, dict) else None
        if not isinstance(stream, dict) or stream.get("size") != (WIDTH, HEIGHT) or stream.get("format") != "RGB888":
            raise RuntimeError("Expected IMX500 preview stream %dx%d RGB888" % (WIDTH, HEIGHT))
        imx500.set_inference_aspect_ratio(imx500.get_input_size())
        # Picamera2 can log an ioctl failure and leave the full sensor ROI in config.
        # A 320 x 320 input requests the centered square of the 4056 x 3040 sensor.
        crop = imx500.config.get("roi")
        if crop is None or crop.to_tuple() != (508, 0, 3040, 3040):
            raise RuntimeError("IMX500 inference crop was not confirmed by Picamera2")

    def stop(_signal, _frame):
        global _inference_running
        _inference_running = False

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    last_counter, sequence, job = None, 0, None
    while _inference_running:
        # A capture that times out stays queued in Picamera2 and still takes a buffer when it completes.
        # Keep waiting for that one: asking again would leave its request unreleased.
        if job is None:
            job = camera.capture_request(wait=False)
        try:
            request = camera.wait(job, timeout=0.25)
        except TimeoutError:
            continue
        job = None
        if request is None:
            continue
        try:
            metadata = request.get_metadata()
            sensor_timestamp = metadata.get("SensorTimestamp")
            if type(sensor_timestamp) is not int or sensor_timestamp < 0:
                raise ValueError("Sensor timestamp unavailable")
            age_ns = time.clock_gettime_ns(time.CLOCK_BOOTTIME) - sensor_timestamp
            if age_ns < 0 or age_ns > 500_000_000:
                continue
            raw_info = metadata.get("CnnOutputTensorInfo")
            if not raw_info:
                continue
            raw_info = bytes(raw_info)
            if len(raw_info) != ctypes.sizeof(tensor_info):
                raise ValueError("Unsupported inference metadata ABI; update Picamera2 and this bridge together")
            info = tensor_info.from_buffer_copy(raw_info)
            counter = info.frameCount
            if counter == last_counter:
                continue  # Never refresh a target using repeated inference metadata.
            last_counter = counter  # Before any drop below, so a dropped inference cannot return with a newer time.
            with contextlib.redirect_stdout(sys.stderr):
                outputs = imx500.get_outputs(metadata, add_batch=True)
                if outputs is None:
                    continue
                detections = person_detections(outputs, camera, imx500, metadata, intrinsics)
                ok, jpeg = _encode_main_jpeg(cv2, request, 65, (WIDTH, HEIGHT), mapped_array_cls)
                if ok and len(jpeg) > 375000:
                    ok, jpeg = _encode_main_jpeg(cv2, request, 40, (WIDTH, HEIGHT), mapped_array_cls)
            if not ok:
                raise ValueError("Preview encoding failed")
            post_age_ns = time.clock_gettime_ns(time.CLOCK_BOOTTIME) - sensor_timestamp
            if post_age_ns < 0 or post_age_ns > 450_000_000:
                continue  # Drop borderline frames after encoding rather than failing the live Bun worker.
            sequence += 1
            packet = {"version": 2, "sequence": sequence, "sensorBootNs": str(sensor_timestamp), "inferenceCounter": counter, "detections": detections}
            if len(jpeg) <= 375000:
                packet["jpeg"] = base64.b64encode(jpeg).decode("ascii")
            print(json.dumps(packet, allow_nan=False, separators=(",", ":")), flush=True)
        finally:
            request.release()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"IMX500 bridge: {error}", file=sys.stderr)
        sys.exit(1)
