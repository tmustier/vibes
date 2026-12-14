import AppKit

@MainActor func testInstructionComparison() throws {
    _ = NSApplication.shared
    let manager = FileManager.default
    let home = manager.temporaryDirectory.appending(path: UUID().uuidString)
    let directory = home.appending(path: ".pi/agent", directoryHint: .isDirectory)
    try manager.createDirectory(at: directory, withIntermediateDirectories: true)
    let root = Installation(directory: directory).root
    try manager.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? manager.removeItem(at: home) }
    let file = directory.appending(path: "AGENTS.md")
    let original = "# Notes\nMine\nKeep\nPersonal\n## Extra\nSomething\n"
    let template = "# Notes\nDefault\nKeep\nTeam\n"
    try Data(original.utf8).write(to: file)
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let workspace = InstructionWorkspace(directory: directory, defaults: defaults)
    assert(workspace.draft?.diff == nil)
    try Data(template.utf8).write(to: root.appending(path: "AGENTS.template.md"))
    workspace.refresh()
    let draft = workspace.draft!
    let diff = draft.diff!
    assert(diff.changes.count == 3 && !draft.changed)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: .borderless, backing: .buffered, defer: false)
    let scroll = InstructionTextView.scrollableTextView()
    window.contentView = scroll
    guard let editor = scroll.documentView as? InstructionTextView else { fatalError("Missing instruction editor") }
    editor.isRichText = false
    editor.allowsUndo = true
    editor.string = original
    editor.setSelectedRange(NSRange(location: 3, length: 3))
    editor.display(draft, showing: false)
    let layout = editor.layoutManager!
    let mine = (original as NSString).range(of: "Mine").location
    func position() -> CGFloat {
        layout.lineFragmentUsedRect(forGlyphAt: layout.glyphIndexForCharacter(at: mine), effectiveRange: nil).minY
    }
    let clean = position()
    editor.display(draft, showing: true)
    assert(position() > clean && !draft.changed && editor.string == original)
    assert(editor.selectedRange() == NSRange(location: 3, length: 3))
    editor.display(draft, showing: false)
    assert(position() == clean && editor.string == original)
    editor.display(draft, showing: true)
    assert(diff.changes[0].restoreLabel == "Restore 1 line")
    assert(diff.changes[2].restoreLabel == "Remove 2 lines")
    editor.setSelectedRange(NSRange(location: mine, length: 0))
    editor.requestRestore([2])
    assert(draft.restorePreview == nil)
    assert(editor.string == "# Notes\nMine\nKeep\nPersonal\n")
    draft.text = editor.string
    assert(draft.changed && draft.diff?.changes.count == 2)
    editor.refreshStyles()
    editor.requestRestore(draft.diff!.sections[0].indices)
    assert(editor.string == template)
    draft.text = editor.string
    assert(draft.diff?.changes.isEmpty == true)
    let saved = try String(contentsOf: file, encoding: .utf8)
    assert(saved == original)
    // Reserved space at the document boundaries must not shift the editable ranges.
    let personal = "Use blue 🐋"
    let baseline = "Use red 🐋\n\n## Removed\n" + String(repeating: "More guidance.\n", count: 40)
    try Data(personal.utf8).write(to: file)
    let edges = try InstructionDraft(draft.file, template: baseline)
    editor.string = personal
    editor.display(edges, showing: true)
    assert(editor.textContainerOrigin.y > 8 && editor.frame.height > window.frame.height)
    assert(editor.textStorage?.attribute(.backgroundColor, at: 4, effectiveRange: nil) != nil)
    assert(editor.string == personal && !edges.changed)
    editor.display(edges, showing: false)
    assert(editor.textContainerOrigin.y == 8)
    assert(editor.textStorage?.attribute(.backgroundColor, at: 4, effectiveRange: nil) == nil)
    editor.display(edges, showing: true)
    editor.requestRestore([1])
    assert(editor.string == personal && edges.restorePreview?.changes == [edges.diff!.changes[1]])
    edges.restorePreview = nil
    editor.requestRestore(Array(edges.diff!.changes.indices), scope: .template)
    assert(editor.string == personal && edges.restorePreview?.scope == .template)
    editor.apply(edges.restorePreview!)
    assert(editor.string == baseline)
    let block = "Use blue 🐋\r\n" + String(repeating: "Do not remove.\r\n", count: 35)
    try Data(block.utf8).write(to: file)
    let clipped = try InstructionDraft(draft.file, template: "Use red 🐋\r\n")
    editor.string = block
    editor.display(clipped, showing: true)
    editor.scroll(.zero)
    editor.requestRestore([0])
    let preview = clipped.restorePreview!
    assert(editor.string == block && !clipped.changed)
    assert(preview.action == "Replace 36 lines with 1 line")
    assert(preview.changes.first?.current == block)
    editor.string = personal
    editor.apply(preview)
    assert(editor.string == personal)
    editor.string = block
    editor.scroll(NSPoint(x: 0, y: editor.bounds.height))
    editor.requestRestore([0])
    assert(clipped.restorePreview != nil && editor.string == block)
    editor.apply(clipped.restorePreview!)
    assert(editor.string == clipped.template)
    editor.string = block
    let word = clipped.diff!.selectedChange((block as NSString).range(of: "blue"))!
    editor.apply(InstructionRestore(draftText: block, changes: [word], scope: .selection))
    assert(editor.string == block.replacingOccurrences(of: "blue", with: "red"))
    workspace.reload()
    workspace.choose(root)
    assert(workspace.draft?.diff == nil)
}
