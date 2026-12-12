import SwiftUI

@main struct VibesApp: App {
    @StateObject private var setup = Setup()
    var body: some Scene {
        Window("Vibes", id: "main") {
            Content().environmentObject(setup)
                .task { await setup.refresh() }
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                    Task { await setup.refresh() }
                }
        }
        .windowStyle(.hiddenTitleBar)
        .windowResizability(.contentMinSize)
        .defaultSize(width: 1060, height: 704)
        .commands {
            CommandMenu("Go") {
                Group {
                    Button("Next Section") { setup.page = setup.page.adjacent() }
                        .keyboardShortcut(.tab, modifiers: .control)
                    Button("Previous Section") { setup.page = setup.page.adjacent(backwards: true) }
                        // AppKit sends a backtab, not a tab, when Shift is held.
                        .keyboardShortcut("\u{19}", modifiers: [.control, .shift])
                    Divider()
                    ForEach(Page.allCases, id: \.self) { page in
                        Button(page.rawValue) { setup.page = page }
                            .keyboardShortcut(page.shortcut.map { KeyboardShortcut(KeyEquivalent($0)) })
                    }
                }.disabled(setup.step != nil)
            }
        }
    }
}
