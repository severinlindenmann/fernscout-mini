// Count faces in photos with Apple's Vision framework (on-device, nothing leaves the Mac).
// Usage: swift faces.swift <image> [<image> ...]   -> one line per image: "<count>\t<path>" (-1 = unreadable)
import Foundation
import Vision

for path in CommandLine.arguments.dropFirst() {
    let url = URL(fileURLWithPath: path)
    let request = VNDetectFaceRectanglesRequest()
    let handler = VNImageRequestHandler(url: url, options: [:])
    do {
        try handler.perform([request])
        let faces = (request.results ?? []).filter { $0.confidence > 0.6 }
        print("\(faces.count)\t\(path)")
    } catch {
        print("-1\t\(path)")
    }
}
