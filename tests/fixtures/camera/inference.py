"""Linux test doubles for the vendor API. Execute the real worker and its stdout protocol."""
import ctypes
import os
import runpy
import sys
import time
from types import SimpleNamespace


class Info(ctypes.LittleEndianStructure):
    # Picamera2 ae3f32ff: 64-byte name, uint32 count, 16 tensor descriptors of 40 bytes.
    _fields_ = [("prefix", ctypes.c_uint32 * 177), ("frameCount", ctypes.c_uint8)]


class Request:
    def __init__(self, index, counter):
        self.index = index
        self.counter = counter
        self.released = False

    def get_metadata(self):
        return {"SensorTimestamp": time.clock_gettime_ns(time.CLOCK_BOOTTIME) - 20000000,
                "CnnOutputTensorInfo": bytes(708) + bytes([self.counter]) + bytes(3), "index": self.index}

    def make_array(self, name):
        assert name == "main"
        return self.index

    def release(self):
        assert not self.released
        self.released = True


class Camera:
    def __init__(self, number):
        # In "slow-once" only the first frame is late, and the next one repeats its inference.
        counters = [7, 7, 8] if sys.argv[1] == "slow-once" else [254, 254, 255, 255, 0, 1, 250]
        self.requests = iter(enumerate(counters))
        self.previous = None
        self.pending = None
        self.slow = True

    def create_preview_configuration(self, **kwargs):
        return kwargs

    def start(self, config, show_preview):
        assert config["main"]["size"] == (640, 480) and not show_preview
        self.config = config

    def camera_configuration(self):
        return self.config

    def capture_request(self, wait):
        assert wait is False and self.pending is None
        assert self.previous is None or self.previous.released
        self.pending = object()
        return self.pending

    def wait(self, job, timeout):
        assert job is self.pending and timeout == .25
        if self.slow:
            # The first frame is late. Picamera2 keeps the job queued after this error.
            self.slow = False
            raise TimeoutError
        index, counter = next(self.requests, (None, None))
        if sys.argv[1] == "stall" and index == 1:
            time.sleep(2)
            os._exit(6)
        if index is None and sys.argv[1].startswith("slow"):
            raise RuntimeError("Out of late frames")
        if index is None:
            time.sleep(5)
            raise RuntimeError("Reader did not terminate after counter regression")
        time.sleep(.015)
        self.previous, self.pending = Request(index, counter), None
        return self.previous

    def cancel_all_and_flush(self):
        self.pending = None

    def stop(self):
        if sys.argv[1].startswith("crop-"):
            assert self.previous is None
            print("stopped before capture", file=sys.stderr)
        else:
            assert self.previous.released

    def close(self):
        print("camera closed", file=sys.stderr)


class Sensor:
    camera_num = 0
    network_intrinsics = SimpleNamespace(task="object detection", postprocess=None,
                                         labels=["person", "bicycle"], bbox_normalization=None, bbox_order=None)

    def __init__(self, path):
        self.config = {}
        if sys.argv[1] == "wrong-label":
            self.network_intrinsics.labels[0] = "bicycle"

    def set_inference_aspect_ratio(self, size):
        assert size == (320, 320)
        if sys.argv[1] == "crop-missing":
            return
        rect = {"crop-rejected": (0, 0, 4056, 3040), "crop-offset": (0, 0, 3040, 3040)}
        self.config["roi"] = SimpleNamespace(to_tuple=lambda: rect.get(sys.argv[1], (508, 0, 3040, 3040)))

    def get_input_size(self):
        return (640, 640) if sys.argv[1] == "wrong-size" else (320, 320)

    def get_outputs(self, metadata, add_batch):
        index = metadata["index"]
        assert index not in (1, 3)  # repeated counter, including after absent tensors
        if index == 2 and sys.argv[1] != "slow-once":
            return None
        return [[[[0.1, 0.2, 0.5, 0.6]]], [[0.2 if index == 4 else 0.95]], [[0]]]

    def convert_inference_coords(self, coords, metadata, camera):
        return (64, 48, 128, 96)


def encode(extension, index, params):
    if sys.argv[1] == "slow" or (sys.argv[1] == "slow-once" and index == 0):
        time.sleep(.55)
    return True, b"\xff\xd8\xff\xd9"


sys.modules.update({
    "picamera2": SimpleNamespace(Picamera2=Camera),
    "picamera2.devices": SimpleNamespace(IMX500=Sensor),
    "picamera2.devices.imx500.imx500": SimpleNamespace(CnnOutputTensorInfoExported=Info),
    "cv2": SimpleNamespace(imencode=encode, IMWRITE_JPEG_QUALITY=1),
})
runpy.run_path("resources/functions/drone/camera/imx500_worker.py", run_name="__main__")
