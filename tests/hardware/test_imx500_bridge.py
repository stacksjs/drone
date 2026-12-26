"""Vendor boundary tests without Pi packages or a camera. Not on-device validation."""
import importlib.util
import math
import io
import json
import sys
from unittest.mock import patch
from pathlib import Path
from types import SimpleNamespace
import unittest

path = Path(__file__).resolve().parents[2] / "resources/functions/drone/camera/imx500_worker.py"
spec = importlib.util.spec_from_file_location("imx500_worker", path)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class Sensor:
    def __init__(self, rect=(128, 96, 256, 288)):
        self.rect = rect
        self.coords = None

    def get_input_size(self):
        return (320, 240)

    def convert_inference_coords(self, coords, metadata, camera):
        self.coords = coords
        return self.rect


def tensors(boxes=None, scores=None, classes=None):
    return [[boxes if boxes is not None else [[0.2, 0.2, 0.8, 0.6]]],
            [scores if scores is not None else [0.9]], [classes if classes is not None else [0]]]


class BridgeContract(unittest.TestCase):
    def test_only_confident_coco_person_is_emitted(self):
        result = bridge.person_detections(tensors(), None, Sensor(), {}, None)
        self.assertEqual(result[0]["label"], "person")
        self.assertEqual(result[0]["confidence"], 0.9)
        for key, value in {"x": 0.2, "y": 0.2, "width": 0.4, "height": 0.6}.items():
            self.assertAlmostEqual(result[0]["box"][key], value)
        self.assertEqual(bridge.person_detections(tensors(scores=[0.49]), None, Sensor(), {}, None), [])
        self.assertEqual(bridge.person_detections(tensors(classes=[1]), None, Sensor(), {}, None), [])

    def test_xy_pixel_boxes_are_normalized_and_reordered_for_sdk(self):
        sensor = Sensor()
        intrinsics = SimpleNamespace(bbox_normalization=True, bbox_order="xy")
        bridge.person_detections(tensors(boxes=[[32, 48, 160, 192]]), None, sensor, {}, intrinsics)
        self.assertEqual(sensor.coords, (0.2, 0.1, 0.8, 0.5))

    def test_mapped_rect_is_clipped_to_preview_and_empty_boxes_are_skipped(self):
        result = bridge.person_detections(tensors(), None, Sensor((-20, -10, 700, 510)), {}, None)
        self.assertEqual(result[0]["box"], {"x": 0, "y": 0, "width": 1, "height": 1})
        self.assertEqual(bridge.person_detections(tensors(), None, Sensor((5, 5, -1, 2)), {}, None), [])

    def test_bad_tensor_shapes_and_nonfinite_values_fail(self):
        for outputs in [[], tensors(scores=[]), tensors(scores=[math.nan]), tensors(boxes=[[0, 0, math.inf, 1]]), tensors(scores=[1.1])]:
            with self.subTest(outputs=outputs), self.assertRaises(ValueError):
                bridge.person_detections(outputs, None, Sensor(), {}, None)

    def test_detection_count_is_bounded(self):
        with self.assertRaises(ValueError):
            bridge.person_detections(tensors(boxes=[[0, 0, 1, 1]] * 33, scores=[0.9] * 33, classes=[0] * 33), None, Sensor(), {}, None)


class PayloadContract(unittest.TestCase):
    def command(self, **changes):
        value = {"version": 1, "kind": "capture", "sessionId": "session", "bootId": "boot", "sequence": 1,
                 "notBeforeMonotonicMs": 1000, "deadlineMonotonicMs": 2000}
        return {**value, **changes}

    def test_bounded_scoped_commands_and_no_replayed_sequence(self):
        self.assertEqual(bridge.payload_command(self.command(), "session", "boot", 0, 1000), (1, 1000, 2000))
        at = 48.00063504046358
        self.assertEqual(bridge.payload_command(self.command(notBeforeMonotonicMs=at, deadlineMonotonicMs=at + 2000),
                                               "session", "boot", 0, at), (1, at, at + 2000))
        for changes in [{"sequence": True}, {"sequence": 0}, {"sequence": 2**32}, {"sessionId": "other"},
                        {"bootId": "other"}, {"notBeforeMonotonicMs": math.nan}, {"deadlineMonotonicMs": 999},
                        {"deadlineMonotonicMs": 4000}, {"notBeforeMonotonicMs": 1010}, {"version": 2}]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                bridge.payload_command(self.command(**changes), "session", "boot", 0, 1000)
        with self.assertRaises(ValueError):
            bridge.payload_command(self.command(), "session", "boot", 1, 1000)

    def test_boot_clock_offset_and_pretrigger_exposure_rejection(self):
        # BOOTTIME includes suspend, MONOTONIC does not. Synthetic offset is 10 seconds.
        meta = {"SensorTimestamp": 11020000000, "ExposureTime": 1000}
        timing = bridge.payload_timestamp(meta, 11040000000, 1040000000, 1042000000, 1000)
        self.assertEqual(timing, (1021.0, 1.0, 1000))
        # Earliest possible exposure start is 1020.0 ms, so not_before_ms = 1021 ms is pre-trigger.
        self.assertIsNone(bridge.payload_timestamp(meta, 11040000000, 1040000000, 1042000000, 1021))

    def test_timestamp_missing_stale_future_or_uncertain_fails(self):
        meta = {"SensorTimestamp": 1020000000, "ExposureTime": 1000}
        for bad in [{}, {**meta, "SensorTimestamp": True}, {**meta, "SensorTimestamp": 1041000000},
                    {**meta, "SensorTimestamp": 1}, {**meta, "ExposureTime": math.inf}, {**meta, "ExposureTime": -1}]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                bridge.payload_timestamp(bad, 1040000000, 1040000000, 1040000000, 1000)
        with self.assertRaises(ValueError):
            bridge.payload_timestamp(meta, 1040000000, 1040000000, 1060000000, 1000)
        with self.assertRaises(ValueError):
            bridge.payload_timestamp(meta, 1040000000, 1040000000, 1030000000, 1000)

    def test_long_exposure_up_to_one_second_is_accepted_within_staleness_budget(self):
        # 800 ms exposure means SensorTimestamp (start-of-exposure) precedes readout BOOTTIME by ~820 ms.
        meta = {"SensorTimestamp": 10_200_000_000, "ExposureTime": 800_000}
        timing = bridge.payload_timestamp(meta, 11_020_000_000, 2_020_000_000, 2_022_000_000, 0)
        self.assertIsNotNone(timing)
        self.assertEqual(timing[2], 800_000)
        # Valid post-trigger long exposure (started at 1100 ms, after not_before_ms = 1000 ms) must not double-subtract exposure.
        post_trigger = bridge.payload_timestamp(
            {"SensorTimestamp": 11_100_000_000, "ExposureTime": 800_000},
            11_920_000_000, 1_920_000_000, 1_922_000_000, 1000,
        )
        self.assertIsNotNone(post_trigger)
        self.assertAlmostEqual(post_trigger[0], 1101.0, places=3)


class PayloadSdkBoundary(unittest.TestCase):
    def run_worker(self, broken_metadata=False, no_camera=False, attempts=(1,), timeout=False, transient_timeouts=0, encoding_failure=False, negotiated=None, model="imx500"):
        class Request:
            released = False
            def get_metadata(self):
                return {} if broken_metadata else {"SensorTimestamp": 11030000000, "ExposureTime": 1000}
            def make_array(self, stream):
                self.stream = stream
                return "pixels"
            def release(self):
                self.released = True

        class Camera:
            def __init__(self):
                self.stopped = self.closed = self.pending = False
                self.events = None
                self.wait_timeouts = []
                self.remaining_transient = transient_timeouts
            def create_preview_configuration(self, **kwargs):
                return kwargs
            def start(self, config, **kwargs):
                self.config = config
            def camera_configuration(self):
                return self.config if negotiated is None else negotiated
            def capture_request(self, **kwargs):
                self.capture_wait = kwargs["wait"]
                self.pending = True
                return "job-1"
            def wait(self, job, *, timeout=None):
                if job != "job-1":
                    raise AssertionError("Expected the queued SDK job")
                self.wait_timeouts.append(timeout)
                if timeout_mode or self.remaining_transient > 0:
                    if self.remaining_transient > 0:
                        self.remaining_transient -= 1
                    raise TimeoutError("SDK request timed out")
                self.pending = False
                return request
            def cancel_all_and_flush(self):
                self.pending = False
                self.events = ["cancel"]
            def stop(self):
                if self.pending:
                    raise AssertionError("Stop queued behind an incomplete capture")
                self.events.append("stop")
                self.stopped = True
            def close(self):
                self.events.append("close")
                self.closed = True

        timeout_mode = timeout
        request, camera = Request(), Camera()
        class Pi:
            def __new__(cls, number):
                return camera
            @staticmethod
            def global_camera_info():
                return [] if no_camera else [{"Model": model, "Id": "fixture-device", "Num": 0}]

        command = {"version": 1, "kind": "capture", "sessionId": "session", "bootId": "boot", "sequence": 1,
                   "notBeforeMonotonicMs": 1000, "deadlineMonotonicMs": 2000}
        syncs = "".join(json.dumps({**command, "kind": "sync", "attempt": attempt}) + "\n" for attempt in attempts)
        source = io.TextIOWrapper(io.BytesIO((syncs + json.dumps(command) + "\n").encode()))
        output = io.StringIO()
        clock_ns = [1040000000]
        def fake_monotonic():
            value = clock_ns[0]
            if timeout_mode and camera.wait_timeouts:
                clock_ns[0] += 300_000_000
            return value
        with patch.dict(sys.modules, {"cv2": SimpleNamespace(IMWRITE_JPEG_QUALITY=1, imencode=lambda *args: (not encoding_failure, b"fixture-jpeg")), "picamera2": SimpleNamespace(Picamera2=Pi)}), \
                patch.object(bridge.sys, "stdin", source), patch.object(bridge.sys, "stdout", output), \
                patch.object(bridge.uuid, "uuid4", return_value=SimpleNamespace(hex="boot")), \
                patch.object(bridge.time, "monotonic_ns", side_effect=fake_monotonic), \
                patch.object(bridge.time, "clock_gettime_ns", return_value=11040000000), \
                patch.object(bridge.time, "CLOCK_BOOTTIME", 7, create=True):
            if timeout:
                with self.assertRaises(TimeoutError):
                    bridge.payload_main("session")
            elif broken_metadata or encoding_failure:
                with self.assertRaises(ValueError):
                    bridge.payload_main("session")
            elif no_camera or model != "imx500" or negotiated is not None:
                with self.assertRaises(RuntimeError):
                    bridge.payload_main("session")
            else:
                bridge.payload_main("session")
        return request, camera, [json.loads(line) for line in output.getvalue().splitlines()]

    def test_clock_reading_can_repeat_only_in_order_and_only_four_times(self):
        _, _, packets = self.run_worker(attempts=(1, 2, 3, 4))
        self.assertEqual([p.get("attempt") for p in packets], [None, 1, 2, 3, 4, None])
        self.assertEqual(packets[-1]["kind"], "capture")
        for attempts in ((2,), (1, 1), (1, 3), (1, 2, 3, 4, 5), (True,), (None,)):
            with self.subTest(attempts=attempts), self.assertRaisesRegex(ValueError, "clock sync"):
                self.run_worker(attempts=attempts)

    def test_still_acquisition_publishes_identity_and_releases_request(self):
        request, camera, packets = self.run_worker()
        self.assertTrue(request.released and camera.stopped and camera.closed)
        self.assertEqual(camera.capture_wait, False)
        self.assertEqual(camera.wait_timeouts, [0.25])
        self.assertEqual(packets[0]["model"], "imx500")
        self.assertEqual(packets[2]["capturedMonotonicMs"], 1030)
        self.assertEqual(packets[2]["sequence"], 1)
        self.assertLess(packets[2]["capturedMonotonicMs"], packets[2]["acknowledgedMonotonicMs"])

    def test_long_exposure_retries_same_queued_job_until_deadline(self):
        request, camera, packets = self.run_worker(transient_timeouts=2)
        self.assertTrue(request.released and camera.stopped and camera.closed)
        self.assertEqual(len(camera.wait_timeouts), 3)
        self.assertEqual(packets[-1]["kind"], "capture")

    def test_invalid_metadata_releases_request_and_closes_device(self):
        request, camera, packets = self.run_worker(broken_metadata=True)
        self.assertTrue(request.released and camera.stopped and camera.closed)
        self.assertEqual(len(packets), 2)  # Handshake and sync only; never a fabricated capture ACK.

    def test_timeout_cancels_pending_sdk_job_before_stop_and_close(self):
        request, camera, packets = self.run_worker(timeout=True)
        self.assertFalse(request.released)  # SDK returned no request to release.
        self.assertTrue(camera.stopped and camera.closed)
        self.assertEqual(camera.events, ["cancel", "stop", "close"])
        self.assertEqual(len(packets), 2)

    def test_encoding_failure_releases_request_without_a_capture_ack(self):
        request, camera, packets = self.run_worker(encoding_failure=True)
        self.assertTrue(request.released and camera.stopped and camera.closed)
        self.assertEqual(len(packets), 2)

    def test_unexpected_stream_fails_before_hello_and_closes_device(self):
        for stream in [{}, {"size": (640, 480), "format": "BGR888"},
                       {"size": (640, 360), "format": "RGB888"},
                       {"size": (800, 480), "format": "RGB888"}]:
            with self.subTest(stream=stream):
                _, camera, packets = self.run_worker(negotiated={"main": stream})
                self.assertEqual(packets, [])
                self.assertFalse(hasattr(camera, "capture_wait"))
                self.assertEqual(camera.events, ["cancel", "stop", "close"])

    def test_module_3_wide_cannot_identify_as_ai_camera(self):
        _, camera, packets = self.run_worker(model="imx708_wide")
        self.assertEqual(packets, [])
        self.assertFalse(hasattr(camera, "config"))

    def test_no_imx500_fails_before_capture(self):
        request, camera, packets = self.run_worker(no_camera=True)
        self.assertFalse(request.released)
        self.assertEqual(packets, [])

    def test_encode_main_jpeg_handles_padded_and_flat_mapped_arrays(self):
        seen = []
        cv2 = SimpleNamespace(
            IMWRITE_JPEG_QUALITY=1,
            imencode=lambda ext, arr, params: (seen.append(arr) or True, b"jpg"),
        )

        class FakeArray:
            def __init__(self, shape):
                self.shape = shape
                self.sliced = None
            def __getitem__(self, key):
                self.sliced = key
                return ("sliced", key)

        class FakeRequest:
            def __init__(self):
                self.fallback_called = False
            def make_array(self, name):
                self.fallback_called = True
                return "fallback-rgb"

        # Padded 3D MappedArray slices to requested (height, width, 3)
        padded = FakeArray((3040, 4096, 3))
        class PaddedMapped:
            def __init__(self, req, stream): self.array = padded
            def __enter__(self): return self
            def __exit__(self, *a): return False
        req1 = FakeRequest()
        ok, data = bridge._encode_main_jpeg(cv2, req1, 85, (4056, 3040), PaddedMapped)
        self.assertTrue(ok and data == b"jpg")
        self.assertFalse(req1.fallback_called)
        self.assertEqual(seen[-1], ("sliced", (slice(None, 3040, None), slice(None, 4056, None), slice(None, None, None))))

        # 1D DMA-stride-padded MappedArray falls back to request.make_array("main")
        flat = FakeArray((3040 * 12224,))
        class FlatMapped:
            def __init__(self, req, stream): self.array = flat
            def __enter__(self): return self
            def __exit__(self, *a): return False
        req2 = FakeRequest()
        ok, data = bridge._encode_main_jpeg(cv2, req2, 85, (4056, 3040), FlatMapped)
        self.assertTrue(ok and data == b"jpg")
        self.assertTrue(req2.fallback_called)
        self.assertEqual(seen[-1], "fallback-rgb")


if __name__ == "__main__":
    unittest.main()
