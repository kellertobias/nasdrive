"""One bounded, orientation-corrected JPEG goes in. No file or network input."""
import json
from pathlib import Path
import sys
import cv2
import numpy as np

cv2.setNumThreads(1)
models = Path(sys.argv[1])
pixels = cv2.imdecode(np.frombuffer(sys.stdin.buffer.read(8388608), np.uint8), cv2.IMREAD_COLOR)
height, width = pixels.shape[:2]
detector = cv2.FaceDetectorYN.create(
    str(models / "face_detection_yunet_2023mar.onnx"), "", (width, height), 0.78, 0.3, 500)
faces = detector.detect(pixels)[1]
results = []
if faces is not None:
    encoder = cv2.FaceRecognizerSF.create(str(models / "face_recognition_sface_2021dec.onnx"), "")
    for face in faces[:32]:
        x, y, w, h = face[:4]
        if min(w, h) < 18:
            continue
        vector = encoder.feature(encoder.alignCrop(pixels, face)).flatten()
        vector /= np.linalg.norm(vector)
        results.append(dict(bounds=[float(x/width), float(y/height), float(w/width), float(h/height)],
                            embedding=vector.round(6).tolist()))
print(json.dumps(results, allow_nan=False))
