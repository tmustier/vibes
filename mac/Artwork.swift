// Draw the Dock tile with the same signal and colours as the app.
import SwiftUI

@main struct Artwork {
    @MainActor static func main() throws {
        let tile = RoundedRectangle(cornerRadius: 188, style: .continuous)
        let icon = Signal(layout: .icon)
            .frame(width: 824, height: 824)
            .background(Color.shell)
            .clipShape(tile)
            .overlay(tile.strokeBorder(Color.muted.opacity(0.45), lineWidth: 6))
            .frame(width: 1024, height: 1024)
            .environment(\.colorScheme, .dark)
        let image = ImageRenderer(content: icon).cgImage!
        let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])!
        try png.write(to: URL(fileURLWithPath: "Mark.png"))
    }
}
