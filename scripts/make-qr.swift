// usage: swift qr.swift <text> <out.png> [module px = 9]
// Draws a QR code (error correction M) with a four-module white quiet zone.
import AppKit
import CoreImage

let args = CommandLine.arguments
let message = args[1], outPath = args[2]
let px = args.count > 3 ? Int(args[3])! : 9
let quiet = 4

let filter = CIFilter(name: "CIQRCodeGenerator")!
filter.setValue(message.data(using: .utf8)!, forKey: "inputMessage")
filter.setValue("M", forKey: "inputCorrectionLevel")
let image = filter.outputImage!
let extent = image.extent.integral
let w = Int(extent.width), h = Int(extent.height)
var buf = [UInt8](repeating: 255, count: w * h * 4)
CIContext(options: [.useSoftwareRenderer: true]).render(
    image, toBitmap: &buf, rowBytes: w * 4, bounds: extent,
    format: .RGBA8, colorSpace: CGColorSpaceCreateDeviceRGB())
func dark(_ x: Int, _ y: Int) -> Bool { buf[(y * w + x) * 4] < 128 }

// Bounding box of the dark modules (the filter adds its own margin).
var minX = w, minY = h, maxX = -1, maxY = -1
for y in 0..<h { for x in 0..<w where dark(x, y) {
    minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
} }
let n = maxX - minX + 1
precondition(n == maxY - minY + 1 && (n - 17) % 4 == 0, "not a square QR matrix")
var m = (0..<n).map { y in (0..<n).map { x in dark(minX + x, minY + y) } }

// A finder pattern's outer row is seven dark modules. A QR code has finders at
// the top left, top right and bottom left, never at the bottom right.
func finder(_ x0: Int, _ y0: Int) -> Bool {
    (0..<7).allSatisfy { m[y0][x0 + $0] && m[y0 + 6][x0 + $0] && m[y0 + $0][x0] && m[y0 + $0][x0 + 6] }
        && (1..<6).allSatisfy { !m[y0 + 1][x0 + $0] && !m[y0 + 5][x0 + $0] }
}
if finder(n - 7, n - 7) && !finder(n - 7, 0) { m.reverse() }   // rows came bottom-up
precondition(finder(0, 0) && finder(n - 7, 0) && finder(0, n - 7) && !finder(n - 7, n - 7), "finder layout")

let side = (n + quiet * 2) * px
let ctx = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
                    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)!
ctx.setFillColor(gray: 1, alpha: 1); ctx.fill(CGRect(x: 0, y: 0, width: side, height: side))
ctx.setFillColor(gray: 0, alpha: 1)
for y in 0..<n { for x in 0..<n where m[y][x] {
    // CGContext's origin is the bottom left; row 0 of the matrix is the top.
    ctx.fill(CGRect(x: (x + quiet) * px, y: side - (y + quiet + 1) * px, width: px, height: px))
} }
let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: outPath))
print("\(outPath): version \((n - 17) / 4), \(n) modules, \(side)x\(side) px")
