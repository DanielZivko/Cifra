#!/usr/bin/env swift
import Foundation
import AppKit
import CoreGraphics
import ImageIO

guard CommandLine.arguments.count >= 3 else {
    fputs("Usage: swift scripts/generate-icons.swift <source-image> <project-root>\n", stderr)
    exit(1)
}

let srcPath = CommandLine.arguments[1]
let rootDir = CommandLine.arguments[2]
let fm = FileManager.default

guard let nsImg = NSImage(contentsOfFile: srcPath),
      let srcCG = nsImg.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("Failed to load source image: \(srcPath)\n", stderr)
    exit(1)
}

/// Builds a continuous superellipse ("squircle") CGPath matching Apple HIG / 2026 rounded icon curvature.
/// Exponent `n = 5.0` produces Apple's signature smooth G2 continuous squircle.
func makeSquirclePath(in rect: CGRect, exponent n: CGFloat = 5.0, steps: Int = 360) -> CGPath {
    let path = CGMutablePath()
    let cx = rect.midX
    let cy = rect.midY
    let a = rect.width / 2.0
    let b = rect.height / 2.0
    let invN = 2.0 / n

    for i in 0...steps {
        let theta = (CGFloat(i) / CGFloat(steps)) * 2.0 * .pi
        let cosT = cos(theta)
        let sinT = sin(theta)
        let x = cx + (cosT >= 0 ? 1.0 : -1.0) * a * pow(abs(cosT), invN)
        let y = cy + (sinT >= 0 ? 1.0 : -1.0) * b * pow(abs(sinT), invN)
        if i == 0 {
            path.move(to: CGPoint(x: x, y: y))
        } else {
            path.addLine(to: CGPoint(x: x, y: y))
        }
    }
    path.closeSubpath()
    return path
}

func makeContext(width: Int, height: Int, opaque: Bool = false) -> CGContext {
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = opaque
        ? CGImageAlphaInfo.noneSkipLast.rawValue
        : CGImageAlphaInfo.premultipliedLast.rawValue
    guard let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: bitmapInfo
    ) else {
        fatalError("Could not allocate CGContext \(width)x\(height)")
    }
    ctx.interpolationQuality = .high
    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)
    return ctx
}

func savePNG(_ cgImage: CGImage, to path: String) {
    let url = URL(fileURLWithPath: path)
    try? fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else {
        fatalError("Failed to create PNG destination: \(path)")
    }
    CGImageDestinationAddImage(dest, cgImage, nil)
    if !CGImageDestinationFinalize(dest) {
        fatalError("Failed to finalize PNG: \(path)")
    }
}

func pngData(_ cgImage: CGImage) -> Data {
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data as CFMutableData, "public.png" as CFString, 1, nil) else {
        fatalError("Failed to create PNG memory destination")
    }
    CGImageDestinationAddImage(dest, cgImage, nil)
    CGImageDestinationFinalize(dest)
    return data as Data
}

/// Renders the master artwork clipped to a 2026 continuous squircle with optional shadow & subtle top glass rim highlight.
func renderSquircleIcon(
    size: Int,
    insetRatio: CGFloat,
    exponent: CGFloat = 5.0,
    withShadow: Bool = true,
    withRimHighlight: Bool = true
) -> CGImage {
    let s = CGFloat(size)
    let ctx = makeContext(width: size, height: size, opaque: false)
    let inset = s * insetRatio
    let rect = CGRect(x: inset, y: inset, width: s - inset * 2.0, height: s - inset * 2.0)
    let squircle = makeSquirclePath(in: rect, exponent: exponent)

    // 1. Soft grounded ambient shadow (macOS 26 / Windows 2026 Fluent aesthetic)
    if withShadow {
        ctx.saveGState()
        ctx.setShadow(
            offset: CGSize(width: 0, height: -s * 0.014),
            blur: s * 0.026,
            color: CGColor(red: 0, green: 0, blue: 0, alpha: 0.36)
        )
        ctx.setFillColor(CGColor(red: 0.13, green: 0.13, blue: 0.13, alpha: 1.0))
        ctx.addPath(squircle)
        ctx.fillPath()
        ctx.restoreGState()
    }

    // 2. Clipped artwork scaled cleanly inside the squircle
    ctx.saveGState()
    ctx.addPath(squircle)
    ctx.clip()
    ctx.draw(srcCG, in: rect)

    // 3. Subtle 2026 specular glass inner rim (helps dark charcoal icons stand out crisply on dark Docks/Taskbars)
    if withRimHighlight {
        let strokeW = max(1.0, s * 0.0045)
        let innerRect = rect.insetBy(dx: strokeW * 0.5, dy: strokeW * 0.5)
        let innerPath = makeSquirclePath(in: innerRect, exponent: exponent)
        ctx.addPath(innerPath)
        ctx.setLineWidth(strokeW)
        ctx.replacePathWithStrokedPath()
        ctx.clip()

        let colors = [
            CGColor(red: 1, green: 1, blue: 1, alpha: 0.24),
            CGColor(red: 1, green: 1, blue: 1, alpha: 0.06),
            CGColor(red: 1, green: 1, blue: 1, alpha: 0.02),
        ] as CFArray
        let locs: [CGFloat] = [0.0, 0.45, 1.0]
        if let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: locs) {
            ctx.drawLinearGradient(
                grad,
                start: CGPoint(x: rect.midX, y: rect.maxY),
                end: CGPoint(x: rect.midX, y: rect.minY),
                options: []
            )
        }
    }
    ctx.restoreGState()

    return ctx.makeImage()!
}

/// Renders a full-bleed opaque square PNG (required by iOS AppIcon & Apple Touch Icon).
func renderOpaqueFullBleed(size: Int) -> CGImage {
    let s = CGFloat(size)
    let ctx = makeContext(width: size, height: size, opaque: true)
    ctx.draw(srcCG, in: CGRect(x: 0, y: 0, width: s, height: s))
    return ctx.makeImage()!
}

/// Renders a circular PNG (Android ic_launcher_round).
func renderCircleIcon(size: Int) -> CGImage {
    let s = CGFloat(size)
    let ctx = makeContext(width: size, height: size, opaque: false)
    let inset = s * 0.02
    let rect = CGRect(x: inset, y: inset, width: s - inset * 2.0, height: s - inset * 2.0)
    ctx.saveGState()
    ctx.addEllipse(in: rect)
    ctx.clip()
    ctx.draw(srcCG, in: rect)
    ctx.restoreGState()
    return ctx.makeImage()!
}

/// Renders Android Adaptive Icon foreground (108dp canvas with centered artwork scaled cleanly inside the 66dp safe zone
/// and a mathematically matched 45° charcoal gradient + feathered mask so there is ZERO visible seam on any launcher shape).
func renderAndroidAdaptiveForeground(size: Int) -> CGImage {
    let s = CGFloat(size)
    let ctx = makeContext(width: size, height: size, opaque: true)
    let logoScale: CGFloat = 0.72
    let logoSize = s * logoScale
    let offset = (s - logoSize) / 2.0
    let logoRect = CGRect(x: offset, y: offset, width: logoSize, height: logoSize)

    // Exact diagonal gradient matching logo-master.jpg: BL rgb(23,23,23) -> TR rgb(87,87,87),
    // aligned to logoRect's exact coordinates and extrapolated smoothly to canvas edges!
    let bgColors = [
        CGColor(red: 23.0 / 255.0, green: 23.0 / 255.0, blue: 23.0 / 255.0, alpha: 1.0),
        CGColor(red: 54.0 / 255.0, green: 54.0 / 255.0, blue: 54.0 / 255.0, alpha: 1.0),
        CGColor(red: 87.0 / 255.0, green: 87.0 / 255.0, blue: 87.0 / 255.0, alpha: 1.0),
    ] as CFArray
    if let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: bgColors, locations: [0.0, 0.5, 1.0]) {
        ctx.drawLinearGradient(
            grad,
            start: CGPoint(x: logoRect.minX, y: logoRect.minY),
            end: CGPoint(x: logoRect.maxX, y: logoRect.maxY),
            options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        )
    }

    // Build a soft feathered alpha mask around the centered logo so even JPEG micro-noise blends invisibly
    let maskCtx = CGContext(
        data: nil,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceGray(),
        bitmapInfo: CGImageAlphaInfo.none.rawValue
    )!
    maskCtx.setFillColor(gray: 0.0, alpha: 1.0)
    maskCtx.fill(CGRect(x: 0, y: 0, width: s, height: s))
    let maskColors = [
        CGColor(gray: 1.0, alpha: 1.0),
        CGColor(gray: 1.0, alpha: 1.0),
        CGColor(gray: 0.0, alpha: 1.0),
    ] as CFArray
    if let radGrad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceGray(), colors: maskColors, locations: [0.0, 0.84, 1.0]) {
        let center = CGPoint(x: s / 2.0, y: s / 2.0)
        maskCtx.drawRadialGradient(
            radGrad,
            startCenter: center,
            startRadius: 0,
            endCenter: center,
            endRadius: logoSize * 0.495,
            options: [.drawsBeforeStartLocation]
        )
    }
    if let maskImg = maskCtx.makeImage() {
        ctx.saveGState()
        ctx.clip(to: CGRect(x: 0, y: 0, width: s, height: s), mask: maskImg)
        ctx.draw(srcCG, in: logoRect)
        ctx.restoreGState()
    } else {
        ctx.draw(srcCG, in: logoRect)
    }

    return ctx.makeImage()!
}

/// Renders a dark splash screen with the centered 2026 Cifra squircle logo.
func renderSplash(width: Int, height: Int) -> CGImage {
    let w = CGFloat(width)
    let h = CGFloat(height)
    let ctx = makeContext(width: width, height: height, opaque: true)
    let bgColors = [
        CGColor(red: 0.165, green: 0.165, blue: 0.165, alpha: 1.0),
        CGColor(red: 0.115, green: 0.115, blue: 0.115, alpha: 1.0),
    ] as CFArray
    if let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: bgColors, locations: [0.0, 1.0]) {
        ctx.drawLinearGradient(
            grad,
            start: CGPoint(x: w * 0.5, y: h),
            end: CGPoint(x: w * 0.5, y: 0),
            options: []
        )
    }

    let badgePx = max(96, Int(min(w, h) * 0.22))
    let badge = renderSquircleIcon(size: badgePx, insetRatio: 0.06, exponent: 5.0, withShadow: true, withRimHighlight: true)
    let bx = (w - CGFloat(badgePx)) / 2.0
    let by = (h - CGFloat(badgePx)) / 2.0
    ctx.draw(badge, in: CGRect(x: bx, y: by, width: CGFloat(badgePx), height: CGFloat(badgePx)))

    return ctx.makeImage()!
}

/// Encodes an array of CGImages into a standard multi-resolution PNG-encoded Windows .ico file.
func writeICO(_ images: [CGImage], to path: String) {
    let pngs = images.map { pngData($0) }
    var out = Data()
    // ICONDIR header (6 bytes)
    let count = UInt16(images.count)
    out.append(contentsOf: [0, 0, 1, 0]) // reserved=0, type=1 (ICO)
    out.append(UInt8(count & 0xFF))
    out.append(UInt8((count >> 8) & 0xFF))

    var offset = UInt32(6 + images.count * 16)
    for (idx, img) in images.enumerated() {
        let w = img.width >= 256 ? UInt8(0) : UInt8(img.width)
        let h = img.height >= 256 ? UInt8(0) : UInt8(img.height)
        let byteCount = UInt32(pngs[idx].count)
        out.append(w)
        out.append(h)
        out.append(0) // color palette
        out.append(0) // reserved
        out.append(contentsOf: [1, 0]) // color planes = 1
        out.append(contentsOf: [32, 0]) // bits per pixel = 32
        var szLE = byteCount.littleEndian
        out.append(Data(bytes: &szLE, count: 4))
        var offLE = offset.littleEndian
        out.append(Data(bytes: &offLE, count: 4))
        offset += byteCount
    }
    for data in pngs {
        out.append(data)
    }
    let url = URL(fileURLWithPath: path)
    try? fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try! out.write(to: url)
}

func runCmd(_ executable: String, _ args: [String]) {
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: executable)
    proc.arguments = args
    try! proc.run()
    proc.waitUntilExit()
    if proc.terminationStatus != 0 {
        fatalError("Command failed: \(executable) \(args.joined(separator: " "))")
    }
}

print("1) Generating macOS 2026 HIG continuous squircle icon (.icns + 1024px)...")
// Apple HIG macOS standard: 824x824 squircle inside 1024x1024 canvas -> insetRatio = 100/1024 = 0.09765
let macMaster1024 = renderSquircleIcon(size: 1024, insetRatio: 100.0 / 1024.0, exponent: 5.0, withShadow: true, withRimHighlight: true)
savePNG(macMaster1024, to: "\(rootDir)/src-tauri/icons/icon_1024.png")

let iconsetDir = "\(rootDir)/src-tauri/icons/Cifra.iconset"
try? fm.removeItem(atPath: iconsetDir)
try! fm.createDirectory(atPath: iconsetDir, withIntermediateDirectories: true)

let macSpecs: [(String, Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]
for (name, sz) in macSpecs {
    let img = renderSquircleIcon(
        size: sz,
        insetRatio: 100.0 / 1024.0,
        exponent: 5.0,
        withShadow: sz >= 32,
        withRimHighlight: sz >= 32
    )
    savePNG(img, to: "\(iconsetDir)/\(name)")
}
runCmd("/usr/bin/iconutil", ["-c", "icns", iconsetDir, "-o", "\(rootDir)/src-tauri/icons/icon.icns"])
try? fm.removeItem(atPath: iconsetDir)

print("2) Generating Windows 2026 Fluent squircle icons (.ico + Tauri PNGs)...")
// Windows 11/2026 Fluent style: fuller squircle (~4.5% inset) so taskbar & Explorer icons stay bold and crisp
let winSizes = [16, 24, 32, 48, 64, 128, 256]
let winFrames = winSizes.map { sz in
    renderSquircleIcon(
        size: sz,
        insetRatio: sz <= 24 ? 0.02 : 0.045,
        exponent: 4.6,
        withShadow: sz >= 48,
        withRimHighlight: sz >= 32
    )
}
writeICO(winFrames, to: "\(rootDir)/src-tauri/icons/icon.ico")
savePNG(renderSquircleIcon(size: 32, insetRatio: 0.04, exponent: 4.6, withShadow: false, withRimHighlight: true), to: "\(rootDir)/src-tauri/icons/32x32.png")
savePNG(renderSquircleIcon(size: 128, insetRatio: 0.05, exponent: 4.8, withShadow: true, withRimHighlight: true), to: "\(rootDir)/src-tauri/icons/128x128.png")
savePNG(renderSquircleIcon(size: 256, insetRatio: 0.05, exponent: 4.8, withShadow: true, withRimHighlight: true), to: "\(rootDir)/src-tauri/icons/128x128@2x.png")

print("3) Generating iOS opaque 1024x1024 AppIcon & Splash screens...")
savePNG(renderOpaqueFullBleed(size: 1024), to: "\(rootDir)/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png")
let iosSplash = renderSplash(width: 2732, height: 2732)
for fname in ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"] {
    let p = "\(rootDir)/ios/App/App/Assets.xcassets/Splash.imageset/\(fname)"
    if fm.fileExists(atPath: p) {
        savePNG(iosSplash, to: p)
    }
}

print("4) Generating Android adaptive, round, legacy mipmaps & splash screens...")
let androidDensities: [(String, Int, Int)] = [
    ("mipmap-mdpi", 48, 108),
    ("mipmap-hdpi", 72, 162),
    ("mipmap-xhdpi", 96, 216),
    ("mipmap-xxhdpi", 144, 324),
    ("mipmap-xxxhdpi", 192, 432),
]
for (folder, legacyPx, adaptivePx) in androidDensities {
    let dir = "\(rootDir)/android/app/src/main/res/\(folder)"
    if fm.fileExists(atPath: dir) {
        savePNG(renderSquircleIcon(size: legacyPx, insetRatio: 0.04, exponent: 4.8, withShadow: true, withRimHighlight: true), to: "\(dir)/ic_launcher.png")
        savePNG(renderCircleIcon(size: legacyPx), to: "\(dir)/ic_launcher_round.png")
        savePNG(renderAndroidAdaptiveForeground(size: adaptivePx), to: "\(dir)/ic_launcher_foreground.png")
    }
}

// Update Android splash PNGs matching each existing splash image's exact dimensions
let resDir = "\(rootDir)/android/app/src/main/res"
if let subdirs = try? fm.contentsOfDirectory(atPath: resDir) {
    for sub in subdirs where sub.hasPrefix("drawable") {
        let splashPath = "\(resDir)/\(sub)/splash.png"
        if fm.fileExists(atPath: splashPath),
           let existing = NSImage(contentsOfFile: splashPath),
           let existingCG = existing.cgImage(forProposedRect: nil, context: nil, hints: nil) {
            let newSplash = renderSplash(width: existingCG.width, height: existingCG.height)
            savePNG(newSplash, to: splashPath)
        }
    }
}

print("5) Generating Web / PWA / In-App icons in public/...")
savePNG(renderSquircleIcon(size: 512, insetRatio: 0.04, exponent: 5.0, withShadow: false, withRimHighlight: true), to: "\(rootDir)/public/icon-512.png")
savePNG(renderSquircleIcon(size: 192, insetRatio: 0.04, exponent: 5.0, withShadow: false, withRimHighlight: true), to: "\(rootDir)/public/icon-192.png")
savePNG(renderSquircleIcon(size: 256, insetRatio: 0.02, exponent: 5.0, withShadow: false, withRimHighlight: true), to: "\(rootDir)/public/logo.png")
savePNG(renderSquircleIcon(size: 64, insetRatio: 0.02, exponent: 4.8, withShadow: false, withRimHighlight: true), to: "\(rootDir)/public/favicon.png")
savePNG(renderOpaqueFullBleed(size: 180), to: "\(rootDir)/public/apple-touch-icon.png")

print("All 2026 platform icons generated successfully!")
