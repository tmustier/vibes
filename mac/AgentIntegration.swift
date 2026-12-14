import AppKit

extension Setup {
    func askPi(file: URL, heading: String?) {
        do {
            let command = try instructionCommand(file: file, heading: heading, launcher: Bundle.main.resourceURL!.appending(path: "Pi.command"))
            if !NSWorkspace.shared.open(command) {
                try? FileManager.default.removeItem(at: command)
                launchError = "Couldn’t open Pi in Terminal."
            }
        } catch { launchError = error.localizedDescription }
    }
}

// Terminal accepts a .command file, not an argument vector. Keep the file and heading
// in a single quoted argument, even when a heading contains shell punctuation.
func instructionCommand(file: URL, heading: String?, launcher: URL) throws -> URL {
    func quote(_ value: String) -> String { "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'" }
    let target = heading.map { "the section titled “\($0)” in " } ?? ""
    let prompt = "Help me edit \(target)the instructions at \(file.path). Ask what I want to change first. Then read the file, propose a focused diff and wait for my explicit approval before writing. Preserve unrelated text and verify the saved change."
    let command = """
    #!/bin/bash
    rm -f "$0"
    exec \(quote(launcher.path)) \(quote(prompt))
    """
    let manager = FileManager.default
    let url = manager.temporaryDirectory.appending(path: "Vibes-\(UUID()).command")
    try Data(command.utf8).write(to: url, options: .withoutOverwriting)
    try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
    return url
}

@MainActor final class DraftGuard: NSObject, NSWindowDelegate {
    weak var window: NSWindow?
    private weak var original: NSWindowDelegate?

    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || original?.responds(to: selector) == true
    }

    override func forwardingTarget(for selector: Selector!) -> Any? { original }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard original?.windowShouldClose?(sender) ?? true else { return false }
        NSApp.terminate(nil)
        return false
    }

    private var pending: (name: String, save: () -> Bool, discard: () -> Void)?

    func register(_ name: String, save: @escaping () -> Bool, discard: @escaping () -> Void) {
        pending = (name, save, discard)
        if let window, window.delegate !== self {
            original = window.delegate
            window.delegate = self
            window.isDocumentEdited = true
        }
    }

    func clear() {
        pending = nil
        if let window, window.delegate === self {
            window.delegate = original
            window.isDocumentEdited = false
        }
    }

    enum Choice { case save, discard, cancel }

    func mayLeave(quitting: Bool = false) -> Bool {
        mayLeave(quitting: quitting) { name in
            let alert = NSAlert()
            alert.messageText = "Save changes to \(name)?"
            alert.informativeText = "If you don’t save, your changes will be lost."
            alert.addButton(withTitle: "Save")
            alert.addButton(withTitle: quitting ? "Quit Without Saving" : "Don’t Save").hasDestructiveAction = true
            alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
            switch alert.runModal() {
            case .alertFirstButtonReturn: return .save
            case .alertSecondButtonReturn: return .discard
            default: return .cancel
            }
        }
    }

    func mayLeave(quitting: Bool = false, ask: (String) -> Choice) -> Bool {
        guard let pending else { return true }
        switch ask(pending.name) {
        case .save: guard pending.save() else { return false }
        case .discard where quitting: return true
        case .discard: pending.discard()
        case .cancel: return false
        }
        clear()
        return true
    }
}
