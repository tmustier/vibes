import SwiftUI

// Rex's Cathode Amber and Merino Light. Keep the app independent of Rex at runtime.
extension Color {
    private static func pair(_ dark: Int, _ light: Int) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let hex = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat(hex >> 16) / 255,
                           green: CGFloat((hex >> 8) & 255) / 255,
                           blue: CGFloat(hex & 255) / 255, alpha: 1)
        })
    }

    static let heading = pair(0xfff5e4, 0x151a22)
    static let bodyText = pair(0xd5cbbd, 0x424955)
    static let ready = pair(0x86cda1, 0x17693e)
    static let shell = pair(0x0f0b06, 0xeceef2)
    static let pane = pair(0x130f08, 0xf8f9fb)
    static let ink = pair(0xf0c88a, 0x1f2328)
    static let muted = pair(0xb49869, 0x62676e)
    static let edge = pair(0x382f22, 0xdadce0)
    static let action = pair(0xffb642, 0x0969da)
    static let onAction = pair(0x140f08, 0xffffff)
}

extension View {
    func panel() -> some View {
        background(Color.ink.opacity(0.022), in: .rect(cornerRadius: 9))
            .overlay { RoundedRectangle(cornerRadius: 9).strokeBorder(Color.edge) }
    }
}

struct Rule: View {
    var body: some View { Color.edge.frame(height: 1) }
}

struct ActionButton: ButtonStyle {
    var primary = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.system(size: 13, weight: .medium))
            .foregroundStyle(primary ? Color.onAction : Color.ink)
            .padding(.horizontal, primary ? 18 : 12).frame(height: primary ? 34 : 28)
            .background(primary ? Color.action : Color.ink.opacity(0.08), in: Capsule())
            .contentShape(Capsule())
            .opacity(!enabled ? 0.45 : configuration.isPressed ? 0.72 : 1)
    }
}

// One dot grid for the home screen, the sidebar and the icon rendered by mac/build.
struct Signal: View {
    enum Layout { case wordmark, signature, icon }
    var layout: Layout = .wordmark

    // Heights above and below the centre line of the waveform.
    private let pulse = [0, 2, 0, 3, 0, 2, 0]
    private let letters = [
        [17, 17, 17, 17, 17, 10, 4], // V
        [31, 4, 4, 4, 4, 4, 31],    // I
        [30, 17, 17, 30, 17, 17, 30],
        [31, 16, 16, 30, 16, 16, 31],
        [15, 16, 16, 14, 1, 1, 30]
    ]

    private func lit(_ x: Int, _ y: Int) -> Bool {
        guard abs(y) <= 3 else { return false }
        if layout != .wordmark {
            let column = x + (layout == .icon ? 3 : 21)
            if pulse.indices.contains(column) { return abs(y) <= pulse[column] }
            if layout == .icon { return false }
        }
        let column = x + (layout == .signature ? 11 : 16)
        return (0..<33).contains(column) && column % 7 < 5 &&
            letters[column / 7][y + 3] & (16 >> (column % 7)) != 0
    }

    var body: some View {
        Canvas { context, size in
            let pitch: CGFloat
            switch layout {
            case .wordmark: pitch = min(size.width / 55, size.height / 13)
            case .signature: pitch = min(size.width / 45, size.height / 9)
            case .icon: pitch = size.width / 9.4
            }
            guard pitch > 0 else { return }
            let centre = CGPoint(x: size.width / 2, y: size.height / 2)
            let span = Int(centre.x / pitch)
            let rows = layout == .wordmark ? 6 : 4
            for x in -span...span {
                for y in -rows...rows {
                    // Leave the rounded corners of the tile clear.
                    if layout == .icon && abs(x) == span && abs(y) == rows { continue }
                    let point = CGPoint(x: centre.x + CGFloat(x) * pitch, y: centre.y + CGFloat(y) * pitch)
                    let on = lit(x, y)
                    let fade = layout == .wordmark ? max(0, 1 - pow(Double(x) / Double(span), 2)) : 1
                    let diameter = pitch * (on ? 0.78 : 0.24)
                    let dot = CGRect(x: point.x - diameter / 2, y: point.y - diameter / 2,
                                     width: diameter, height: diameter)
                    let color = on ? Color.ink : Color.muted.opacity(fade * 0.32)
                    context.fill(Path(ellipseIn: dot), with: .color(color))
                }
            }
        }
    }
}
