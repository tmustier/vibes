import SwiftUI

@main struct VibesApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.openWindow) private var openWindow
    private var setup: Setup { delegate.setup }

    var body: some Scene {
        Window("Vibes", id: "main") {
            Content().environment(setup)
                .onAppear { delegate.openWindow = openWindow }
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
                        .keyboardShortcut(.backTab, modifiers: [.control, .shift])
                    Divider()
                    ForEach(Page.allCases, id: \.self) { page in
                        Button(page.rawValue) { setup.page = page }
                            .keyboardShortcut(page.shortcut(lastAgent: setup.browser.lastAgent).map { KeyboardShortcut(KeyEquivalent($0)) })
                    }
                }.disabled(setup.onboarding)
            }
        }
    }
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate {
    let setup = Setup()
    var openWindow: OpenWindowAction?

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard setup.drafts.mayLeave(quitting: true) else { return .terminateCancel }
        let store = setup.featureStore
        guard store.hasUnsavedChanges else { return .terminateNow }
        Task {
            let quit = await store.confirmQuit(ask: askToSave)
            if !quit { openWindow?(id: "main") }
            sender.reply(toApplicationShouldTerminate: quit)
        }
        return .terminateLater
    }

    private func askToSave() -> FeatureStore.QuitChoice {
        let alert = NSAlert()
        alert.messageText = "You have unsaved changes."
        alert.informativeText = "Vibes couldn’t save your feature changes. If you quit now, you’ll lose them."
        alert.addButton(withTitle: "Retry Save")
        alert.addButton(withTitle: "Quit Without Saving").hasDestructiveAction = true
        alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
        switch alert.runModal() {
        case .alertFirstButtonReturn: return .retry
        case .alertSecondButtonReturn: return .discard
        default: return .cancel
        }
    }
}
