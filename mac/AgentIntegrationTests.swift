import AppKit

@MainActor func testAgentNavigation(_ setup: Setup) throws {
    let drafts = setup.drafts
    var attempts = 0
    var discarded = false
    drafts.register("Instructions", save: { attempts += 1; return attempts == 2 }, discard: { discarded = true })
    assert(drafts.mayLeave(quitting: true) { _ in .discard })
    assert(!discarded && !drafts.mayLeave(quitting: true) { _ in .cancel })
    assert(!drafts.mayLeave(quitting: true) { name in assert(name == "Instructions"); return .save })
    assert(drafts.mayLeave { _ in .save } && !discarded)
    assert(drafts.mayLeave { _ in fatalError("Successful save should clear the guard") })
    drafts.register("Worker", save: { false }, discard: { discarded = true })
    assert(drafts.mayLeave { _ in .discard } && discarded)

    setup.page = .delegation
    setup.follow(.mainAgent) { setup.instructions.open(.delegation) }
    assert(setup.instructions.mode == .delegation && setup.browser.history == [.delegation])
    setup.follow(.models)
    setup.back()
    assert(setup.page == .mainAgent)
    setup.back()
    assert(setup.page == .delegation)
    setup.page = .overview
    assert(setup.browser.history.isEmpty)

    let home = setup.installation.directory
    let bin = home.appending(path: ".local/bin")
    let manager = FileManager.default
    try manager.createDirectory(at: bin, withIntermediateDirectories: true)
    let pi = bin.appending(path: "pi")
    try Data("#!/bin/bash\n[[ $# == 1 ]] && printf '%s' \"$1\"\n".utf8).write(to: pi)
    try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: pi.path)
    let file = home.appending(path: "Alex's notes/AGENTS.md")
    let heading = "Pi's `notes`, $HOME & \"quotes\""
    let launcher = Bundle.main.resourceURL!.appending(path: "Vibes.app/Contents/Resources/Pi.command")
    let command = try instructionCommand(file: file, heading: heading, launcher: launcher)
    defer { try? manager.removeItem(at: command) }
    let process = Process(), output = Pipe()
    process.executableURL = command
    process.environment = ["HOME": home.path, "PATH": "/bin:/usr/bin"]
    process.standardOutput = output
    try process.run()
    let prompt = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    process.waitUntilExit()
    assert(process.terminationStatus == 0 && prompt.contains(file.path) && prompt.contains(heading))
    assert(!manager.fileExists(atPath: command.path))
}
