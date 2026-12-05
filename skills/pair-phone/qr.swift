// QR codes with Apple's Core Image (on-device, nothing to install).
// Usage: swift qr.swift make <out.png>   -> encodes the text read from stdin (never from the command line,
//                                           so the phone key does not show in the process list)
//        swift qr.swift read <in.png>    -> prints the text of the first QR code in the image (tests)
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count == 3 else { FileHandle.standardError.write("usage: qr.swift make|read <png>\n".data(using: .utf8)!); exit(2) }
let url = URL(fileURLWithPath: args[2])

switch args[1] {
case "make":
    let text = FileHandle.standardInput.readDataToEndOfFile()
    guard !text.isEmpty, let f = CIFilter(name: "CIQRCodeGenerator") else { exit(1) }
    f.setValue(text, forKey: "inputMessage")
    f.setValue("M", forKey: "inputCorrectionLevel")
    guard let code = f.outputImage else { exit(1) }
    // 12 px per module and a 4-module white border: easy for a phone camera from a laptop screen.
    let scaled = code.transformed(by: CGAffineTransform(scaleX: 12, y: 12))
    let pad = 48.0
    let canvas = CGRect(x: -pad, y: -pad, width: scaled.extent.width + 2 * pad, height: scaled.extent.height + 2 * pad)
    let img = scaled.composited(over: CIImage(color: .white).cropped(to: canvas))
    let ctx = CIContext()
    guard let cg = ctx.createCGImage(img, from: canvas),
          let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { exit(1) }
    CGImageDestinationAddImage(dest, cg, nil)
    exit(CGImageDestinationFinalize(dest) ? 0 : 1)
case "read":
    guard let img = CIImage(contentsOf: url),
          let det = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]),
          let first = det.features(in: img).compactMap({ ($0 as? CIQRCodeFeature)?.messageString }).first
    else { exit(1) }
    print(first)
default:
    exit(2)
}
