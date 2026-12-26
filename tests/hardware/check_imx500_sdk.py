"""Opt-in Picamera2 package check. No camera is opened or firmware uploaded."""
import ctypes
import hashlib
import importlib.util
import os
from pathlib import Path
import unittest

import cv2
from libcamera import Rectangle
import numpy as np
from picamera2.devices import IMX500
from picamera2.devices.imx500.imx500 import CnnOutputTensorInfoExported as Info

path = Path(__file__).resolve().parents[2] / "resources/functions/drone/camera/imx500_worker.py"
spec = importlib.util.spec_from_file_location("imx500_worker", path)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class PackageSensor(IMX500):
    """Exercise the 0.3.39 package parser independently of its hardware constructor."""
    def __init__(self):
        self.device_fd = open(os.devnull, "rb")
        self._IMX500__cfg = {"network_file": bridge.MODEL, "input_tensor": {}, "roi": Rectangle(0, 0, 4056, 3040)}
        self._IMX500__ni_from_network(bridge.MODEL)


class RecordedCrop(PackageSensor):
    def set_inference_roi_abs(self, roi):
        self.config["roi"] = Rectangle(*roi)


class Preview:
    def camera_configuration(self):
        return {"main": {"size": (640, 480), "format": "RGB888"}, "raw": {"size": (4056, 3040)}}

    def create_preview_configuration(self, **kwargs):
        return kwargs

    def start(self, config, show_preview):
        pass

    def capture_request(self):
        raise AssertionError("capture attempted after rejected crop")


class PackageTest(unittest.TestCase):
    def setUp(self):
        self.assertEqual(hashlib.sha256(Path(bridge.MODEL).read_bytes()).hexdigest(),
                         "c7d92dd1e6dce90ac22aa8d34a8f115ed2505021987aa25dcdfad182409d526c")

    def test_rejected_crop(self):
        # The real SDK issues its crop ioctl against a non-camera descriptor.
        sensor = PackageSensor()
        self.addCleanup(sensor.device_fd.close)
        with self.assertRaisesRegex(RuntimeError, "IMX500 inference crop"):
            bridge.run_inference(Preview(), sensor, sensor.network_intrinsics, Info, cv2)
        self.assertEqual(sensor.config["roi"].to_tuple(), (0, 0, 4056, 3040))

    def test_installed_model_and_synthetic_output(self):
        sensor = RecordedCrop()
        self.addCleanup(sensor.device_fd.close)
        self.assertEqual((ctypes.sizeof(Info), Info.frameCount.offset, Info.frameCount.size), (712, 708, 1))
        self.assertEqual(sensor.get_input_size(), (320, 320))
        intrinsics = sensor.network_intrinsics
        self.assertEqual((intrinsics.task, intrinsics.postprocess, intrinsics.labels[0]), ("object detection", None, "person"))
        sensor.set_inference_aspect_ratio(sensor.get_input_size())
        self.assertEqual(sensor.config["roi"].to_tuple(), (508, 0, 3040, 3040))

        info = Info()
        info.num_tensors = 3
        info.frameCount = 255
        for tensor, shape in zip(info.info, [(2, 4), (2,), (2,)]):
            tensor.num_dimensions = len(shape)
            tensor.tensor_data_num = int(np.prod(shape))
            for axis, size in enumerate(shape):
                tensor.size[axis] = size
        metadata = {"CnnOutputTensorInfo": bytes(info), "ScalerCrop": (0, 0, 4056, 3040),
                    "CnnOutputTensor": [.25, .25, .375, .25, .75, .75, .625, .75, .99, .91, 0, 1]}
        outputs = sensor.get_outputs(metadata, add_batch=True)
        detections = bridge.person_detections(outputs, Preview(), sensor, metadata, intrinsics)
        self.assertEqual(len(detections), 1)
        self.assertEqual(detections[0]["box"], dict(x=.375, y=.25, width=.25, height=.5))
        image = np.zeros((480, 640, 3), dtype=np.uint8)
        ok, jpeg = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 65])
        self.assertTrue(ok)
        self.assertEqual(cv2.imdecode(jpeg, cv2.IMREAD_COLOR).shape, image.shape)


if __name__ == "__main__":
    unittest.main()
