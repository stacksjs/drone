#!/usr/bin/python3
"""Exercise the transferred worker without loading vendor modules or opening a camera."""
import json
import os
from pathlib import Path
import runpy
import sys
import time
from types import SimpleNamespace


full = "--full-still" in sys.argv
size = (4056, 3040) if full else (640, 480)


class Request:
    def get_metadata(self):
        return {"SensorTimestamp": time.clock_gettime_ns(time.CLOCK_BOOTTIME) - 1000000,
                "ExposureTime": 750}

    def make_array(self, name):
        assert name == "main"
        return "test-frame"

    def release(self):
        pass


class Camera:
    @staticmethod
    def global_camera_info():
        return [{"Model": "imx500", "Num": i, "Id": f"fixture-{i}"}
                for i in range(int(os.environ["FIXTURE_CAMERA_COUNT"]))]

    def __init__(self, number):
        assert number == 0
        self.pending = None

    def create_preview_configuration(self, **kwargs):
        return kwargs

    def create_still_configuration(self, **kwargs):
        assert full and kwargs["raw"] == {"size": size}
        assert kwargs["controls"] == {"FrameRate": 10} and kwargs["buffer_count"] == 2 and not kwargs["queue"]
        return kwargs

    def start(self, config, show_preview):
        assert config["main"] == {"size": size, "format": "RGB888"} and not show_preview

    def camera_configuration(self):
        if full:
            raw = (2028, 1520) if os.environ.get("FIXTURE_STREAM") == "binned" else size
            return {"main": {"size": size, "format": "RGB888"}, "raw": {"size": raw}}
        height = 360 if os.environ.get("FIXTURE_STREAM") == "cropped" else 480
        return {"main": {"size": (640, height), "format": "RGB888", "stride": 1920}}

    def capture_request(self, wait):
        assert wait is False and self.pending is None
        self.pending = object()
        return self.pending

    def wait(self, job, timeout):
        assert job is self.pending and 0 < timeout <= 0.25
        time.sleep(.02)
        self.pending = None
        return Request()

    def cancel_all_and_flush(self):
        pass

    def stop(self):
        pass

    def close(self):
        pass


def encode(ext, frame, params):
    assert ext == ".jpg" and frame == "test-frame" and params == [1, 85]
    return True, Path(os.environ.get("FIXTURE_JPEG", Path(__file__).with_name("green.jpg"))).read_bytes()


# Inject asymmetric sync transit after the worker timestamps its response.
serialize = json.dumps


def packet(data, **kwargs):
    if data.get("kind") == "sync" and os.environ.get("FIXTURE_SYNC_DELAY"):
        time.sleep(.025 if os.environ["FIXTURE_SYNC_DELAY"] == "late" else .004)
    return serialize(data, **kwargs)


json.dumps = packet
# The worker ends with its owner, so the owner must be this process's parent.
assert sys.argv[1] == "-u" and sys.argv[3:-1] == ["--payload", "--parent-pid", str(os.getppid())] + (["--full-still"] if full else []) + ["--session"]
sys.modules["picamera2"] = SimpleNamespace(Picamera2=Camera)
sys.modules["cv2"] = SimpleNamespace(imencode=encode, IMWRITE_JPEG_QUALITY=1)
sys.argv = sys.argv[2:]
runpy.run_path(sys.argv[0], run_name="__main__")
