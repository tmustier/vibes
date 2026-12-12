import SwiftUI

enum PrivacyPane: String {
    case accessibility = "Accessibility", screen = "ScreenCapture", microphone = "Microphone"
    var symbol: String {
        switch self {
        case .accessibility: "accessibility"
        case .screen: "display"
        case .microphone: "mic"
        }
    }
    var title: String {
        switch self {
        case .accessibility: "Accessibility"
        case .screen: "Screen & System Audio Recording"
        case .microphone: "Microphone"
        }
    }
    var link: URL {
        URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_\(rawValue)")!
    }
}

// No Accessibility permission is needed by Vibes. Position our own small, draggable
// guide alongside Settings, without moving the user's windows or inspecting their contents.
@MainActor enum PrivacyGuide {
    private static var guide: NSPanel?

    static func show(_ pane: PrivacyPane, app: URL?) {
        guide?.close()
        let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 268, height: 265),
                            styleMask: [.titled, .closable, .nonactivatingPanel], backing: .buffered, defer: false)
        guide = panel
        panel.title = "Vibes"
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.level = .floating
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        panel.contentView = NSHostingView(rootView: PermissionSteps(pane: pane, app: app) { [weak panel] in
            panel?.close()
            NSApp.activate()
            NSApp.windows.first { $0.title == "Vibes" && !($0 is NSPanel) }?.makeKeyAndOrderFront(nil)
        })
        NSWorkspace.shared.open(pane.link, configuration: .init()) { settings, error in
            Task { @MainActor in
                guard panel == guide else { return }
                if let error {
                    NSAlert(error: error).runModal()
                    return
                }
                place(panel, beside: settings?.processIdentifier)
                panel.orderFrontRegardless()
            }
        }
    }

    private static func place(_ panel: NSPanel, beside pid: pid_t?) {
        guard let main = NSScreen.screens.first else { return }
        let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
        let bounds = windows.first { $0[kCGWindowOwnerPID as String] as? pid_t == pid && $0[kCGWindowLayer as String] as? Int == 0 }?[kCGWindowBounds as String] as? NSDictionary
        let frame = bounds.flatMap { CGRect(dictionaryRepresentation: $0) }.map {
            CGRect(x: $0.minX, y: main.frame.maxY - $0.maxY, width: $0.width, height: $0.height)
        }
        let screen = NSScreen.screens.first { frame?.intersects($0.frame) == true } ?? NSScreen.main ?? main
        let area = screen.visibleFrame.insetBy(dx: 10, dy: 10)
        let width = panel.frame.width
        let left = (frame?.minX ?? area.minX) - area.minX
        let right = area.maxX - (frame?.maxX ?? area.maxX)
        let x = right >= left ? min((frame?.maxX ?? area.maxX) + 10, area.maxX - width)
                              : max((frame?.minX ?? area.minX) - width - 10, area.minX)
        let y = min(area.maxY, max(area.minY + panel.frame.height, frame?.maxY ?? area.maxY))
        panel.setFrameTopLeftPoint(NSPoint(x: x, y: y))
    }
}

private struct PermissionSteps: View {
    let pane: PrivacyPane
    let app: URL?
    let done: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(pane.title).font(.headline)
            if let app {
                Text("Drag this app into the list in System Settings, or use + to add it. Turn on its switch.")
                HStack {
                    Image(nsImage: NSWorkspace.shared.icon(forFile: app.path)).resizable().frame(width: 24, height: 24)
                    Text(app.lastPathComponent).fontWeight(.medium)
                }.padding(8).panel().onDrag { NSItemProvider(object: app as NSURL) }
                Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([app]) }
            } else if pane == .microphone {
                Text("Start voice in Pi to request access. Allow the app named by macOS, then check its switch here. If it isn’t listed, start a recording first.")
            } else {
                Text("Start Computer Use in Pi. In System Settings, turn on the app named in the macOS prompt. Check the result with /computer-use-status in Pi.")
            }
            Text("If macOS asks, quit and reopen the app you just allowed.").foregroundStyle(Color.muted)
            Button("Back to Vibes", action: done).buttonStyle(ActionButton(primary: true))
        }.fixedSize(horizontal: false, vertical: true).padding(16).frame(width: 268, alignment: .leading)
            .foregroundStyle(Color.ink).background(Color.pane)
    }
}
