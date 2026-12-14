import Foundation

@MainActor func testInstructions() throws {
    let manager = FileManager.default
    let root = manager.temporaryDirectory.appending(path: UUID().uuidString).resolvingSymlinksInPath()
    defer { try? manager.removeItem(at: root) }
    let directory = root.appending(path: ".pi/agent")
    let personal = InstructionFile.personal(directory)
    let empty = try InstructionDraft(personal)
    assert(empty.missing && !empty.changed)
    empty.text += empty.sectionSuffix("New section") + "Keep it short.\n"
    assert(!manager.fileExists(atPath: personal.url.path))
    try empty.save()
    assert(empty.saved && !empty.changed && !empty.missing)
    let created = try String(contentsOf: personal.url, encoding: .utf8)
    assert(created == "## New section\n\nKeep it short.\n")

    let intro = "Notes 🌿\r\n# Rules\r\n```md\r\n## Delegation\r\n```\r\n~~~\r\n# Approval\r\n~~~\r\n"
    let original = "## Models and subagents\r\n\r\nAsk for help."
    let tail = "\r\n\r\n## Outbound communication\r\nAsk first.\r\n## Other\r\nStay.  "
    let document = intro + original + tail
    try Data(document.utf8).write(to: personal.url)
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let workspace = InstructionWorkspace(directory: directory, defaults: defaults)
    workspace.open(.delegation)
    let draft = workspace.draft!
    assert(draft.headings.map(\.title) == ["Rules", "Models and subagents", "Outbound communication", "Other"])
    assert(draft.heading(for: workspace.mode)?.start == intro.utf16.count)
    assert(draft.text == document && !draft.changed)
    let matches = draft.matches("ASK")
    assert(matches.count == 2 && matches[0].location == (document as NSString).range(of: "Ask").location)
    assert(draft.matches("outbound").count == 1 && draft.matches("").isEmpty)
    draft.caret = matches[1].location
    assert(draft.current?.title == "Outbound communication")
    workspace.refresh()
    assert(workspace.draft === draft && draft.caret == matches[1].location)
    let edited = "## Delegation\r\n\r\nThink independently."
    draft.text = draft.text.replacingOccurrences(of: original, with: edited)
    assert(draft.headings[1].title == "Delegation" && draft.changed)
    try draft.save()
    let saved = try Data(contentsOf: personal.url)
    assert(saved == Data((intro + edited + tail).utf8))
    assert(!draft.changed && draft.saved)
    draft.text += draft.sectionSuffix("Another")
    assert(draft.text.hasSuffix("\r\n\r\n## Another\r\n\r\n") && !draft.saved)
    try draft.save()
    workspace.open(.approvals)
    let approvals = workspace.draft!
    assert(approvals.heading(for: workspace.mode)?.title == "Outbound communication")
    approvals.text += " Check details."
    try Data("Another edit".utf8).write(to: personal.url)
    workspace.refresh()
    assert(workspace.draft === approvals && approvals.text.hasSuffix("Check details."))
    do { try approvals.save(); assertionFailure("Must reject a stale save") }
    catch let error as Installation.Failure { assert(error.message.contains("changed on disk")) }
    workspace.reload()
    let newer = workspace.draft!
    assert(newer.heading(for: workspace.mode) == nil && newer.text == "Another edit")
    newer.text = "# Rules\nFirst\n# Rules\nSecond"
    newer.caret = newer.headings[1].start
    assert(newer.current?.start == "# Rules\nFirst\n".utf16.count)
    newer.text += " edit"
    newer.text += newer.sectionSuffix("Notes") + "New rule"
    assert(newer.text == "# Rules\nFirst\n# Rules\nSecond edit\n\n## Notes\n\nNew rule")
    let unchanged = try String(contentsOf: personal.url, encoding: .utf8)
    assert(unchanged == "Another edit", "Changing sections must not write until Save")
    workspace.reload()
    let pending = try InstructionDraft(personal)
    pending.text += " Edit"
    let personalOverride = directory.appending(path: "AGENTS.override.md")
    try Data("# Approvals".utf8).write(to: personalOverride)
    do { try pending.save(); assertionFailure("Must not save to a file that is no longer active") }
    catch let error as Installation.Failure { assert(error.message.contains("changed on disk")) }
    workspace.refresh()
    assert(workspace.selected.url == personalOverride && workspace.draft?.text == "# Approvals")
    try manager.removeItem(at: personalOverride)
    workspace.refresh()
    assert(workspace.selected.url == personal.url && workspace.draft?.text == unchanged)

    let project = root.appending(path: "project")
    let folder = project.appending(path: "nested")
    try manager.createDirectory(at: folder, withIntermediateDirectories: true)
    let parent = project.appending(path: "AGENTS.override.md")
    let local = folder.appending(path: "CLAUDE.md")
    try Data().write(to: parent)
    try Data().write(to: project.appending(path: "AGENTS.md"))
    workspace.choose(project)
    workspace.choose(folder)
    workspace.choose(folder)
    let files = workspace.files
    assert(workspace.selected.url == folder.appending(path: "AGENTS.md") && workspace.draft?.missing == true)
    workspace.load(files[files.count - 2])
    assert(workspace.selected.url == parent)
    workspace.open(.personal)
    assert(workspace.selected.url == personal.url)
    let restored = InstructionWorkspace(directory: directory, defaults: defaults)
    assert(restored.recent.map(\.path) == [folder.path, project.path])
    assert(files.first?.url == personal.url)
    assert(files.suffix(2).map(\.url) == [parent, folder.appending(path: "AGENTS.md")])
    let absent = try InstructionDraft(files.last!)
    absent.text = "Project rules"
    try Data().write(to: absent.file.url)
    do { try absent.save(); assertionFailure("Must not overwrite a new file") }
    catch let error as Installation.Failure { assert(error.message.contains("changed on disk")) }
    try manager.removeItem(at: absent.file.url)
    let target = root.appending(path: "shared.md")
    try saved.write(to: target)
    try manager.createSymbolicLink(at: local, withDestinationURL: target)
    let linked = InstructionFile.project(folder, directory: directory).last!
    assert(linked.url == local)
    let linkDraft = try InstructionDraft(linked)
    linkDraft.text = "Updated"
    try linkDraft.save()
    let destination = try manager.destinationOfSymbolicLink(atPath: local.path)
    let updated = try String(contentsOf: target, encoding: .utf8)
    assert(destination == target.path && updated == "Updated")
    let stale = try InstructionDraft(linked)
    let other = root.appending(path: "other.md")
    try Data(updated.utf8).write(to: other)
    try manager.removeItem(at: local)
    try manager.createSymbolicLink(at: local, withDestinationURL: other)
    stale.text = "Would overwrite the wrong file"
    do { try stale.save(); assertionFailure("Must reject a retargeted link") }
    catch let error as Installation.Failure { assert(error.message.contains("changed on disk")) }
    try manager.removeItem(at: other)
    do { _ = try InstructionDraft(linked); assertionFailure("Must not replace a broken link") }
    catch { assert(!manager.fileExists(atPath: other.path)) }

    let git = project.appending(path: ".git/worktrees/nested")
    try manager.createDirectory(at: git, withIntermediateDirectories: true)
    try Data().write(to: git.appending(path: "HEAD"))
    try Data("../..\n".utf8).write(to: git.appending(path: "commondir"))
    try Data("gitdir: ../.git/worktrees/nested\n".utf8).write(to: folder.appending(path: ".git"))
    let override = folder.appending(path: "AGENTS.override.md")
    try Data().write(to: override)
    let nested = InstructionFile.project(folder, directory: directory).map(\.url)
    assert(nested.last == override && !nested.contains(parent))
}
