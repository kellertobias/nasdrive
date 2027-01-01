"""Classify a bounded local thumbnail, keeping predictions separate from user tags."""
import json
import os
from pathlib import Path
import re
import sys

import cv2
import numpy as np

if sys.platform == "linux":
    os.nice(10)
cv2.setNumThreads(1)
models = Path(sys.argv[1])
labels = re.findall(r'"([^"]+)"', (models / "labelsimagenet1k.h").read_text())
assert len(labels) == 1000
image = cv2.imdecode(np.frombuffer(sys.stdin.buffer.read(8388608), np.uint8), cv2.IMREAD_COLOR)
rgb = cv2.cvtColor(cv2.resize(image, (224, 224)), cv2.COLOR_BGR2RGB)
pixels = (rgb / 255.0 - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225]
net = cv2.dnn.readNet(str(models / "image_classification_mobilenetv2_2022apr.onnx"))
net.setInput(pixels.transpose(2, 0, 1)[None].astype(np.float32))
scores = net.forward().flatten()
if not np.isclose(scores.sum(), 1):
    scores = np.exp(scores - scores.max())
    scores /= scores.sum()
print(json.dumps([labels[i] for i in scores.argsort()[::-1][:3] if scores[i] >= 0.18]))
