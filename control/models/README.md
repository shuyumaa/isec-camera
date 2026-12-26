# Models for the player check

They run in one worker on the server's processor. Nothing is trained or fine-tuned here.

| File | Does | Source | Licence |
|---|---|---|---|
| `yunet.onnx` | Finds faces | [OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) | MIT |
| `sface.onnx` | Compares faces | [OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) | Apache 2.0 |
| `minifasnet.onnx` | Tells a person from a print or a screen | MiniFASNetV2 by [Minivision](https://github.com/minivision-ai/Silent-Face-Anti-Spoofing), [exported to ONNX by garciafido](https://huggingface.co/garciafido/minifasnet-v2-anti-spoofing-onnx) | [Apache 2.0](LICENSE-APACHE-2.0.txt) |

`minifasnet.onnx` has SHA-256 `d7b3cd9ba8a7ceb13baa8c4720902e27ca3112eff52f926c08804af6b6eecc7b`.
Its export page says to scale pixels to 0–1 and that the first answer means a live person. Both are wrong: like the original, it takes 0–255, and the **second** answer means a person. With the page's settings every face, real or not, counts as fake.
