#!/bin/sh
# Install at build time. Never fetch models during a user's session.
set -eu
mkdir -p "$1"
cd "$1"
fetch() {
  file=${1##*/}
  curl --fail --retry 3 -sSL "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/$1" -o "$file"
  printf '%s  %s\n' "$2" "$file" | sha256sum -c -
  curl --fail --retry 3 -sSL "https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/${1%/*}/LICENSE" -o "$file.LICENSE"
}
fetch face_detection_yunet/face_detection_yunet_2023mar.onnx 8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4
fetch face_recognition_sface/face_recognition_sface_2021dec.onnx 0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79
fetch image_classification_mobilenet/image_classification_mobilenetv2_2022apr.onnx c0c3f76d93fa3fd6580652a45618618a220fced18babf65774ed169de0432ad5
curl --fail --retry 3 -sSL https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/image_classification_mobilenet/labelsimagenet1k.h -o labelsimagenet1k.h
echo '1352312acbeeddd1df9533d63babd34173a6d65f80c649d7635c00d8c2f69148  labelsimagenet1k.h' | sha256sum -c -
