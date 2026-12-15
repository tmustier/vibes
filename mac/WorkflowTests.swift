import Foundation

@MainActor func testWorkflows() async {
    await testHomeUpdate()
    let startup = StartupCheck()
    await startup.run { Data("WARNING: A connector has no tools\nPi started cleanly.".utf8) }
    assert(startup.state == .warnings(["A connector has no tools"]))
    await startup.run { throw Installation.Failure(message: "failed") }
    assert(startup.state == .failed("failed"))
    await startup.run { Data() }
    assert(startup.state == .passed)

    let need = Prerequisite("Example", false, "Example")
    var action = PrerequisiteState.confirming(need)
    action.launch(need) { _ in false }
    guard case .idle = action else { fatalError("Failed launch requested recheck") }
    action = .confirming(need)
    action.launch(need) { _ in true }
    action.dismiss()
    guard case .awaitingRecheck(need.id) = action else { fatalError("Dismissal lost install handoff") }

    let added = PiExtension(path: "/tmp/example", name: "Example", source: "Personal", feature: nil,
                            packageName: nil, version: nil, enabled: true, replaced: false, commands: [], tools: [])
    let scanned = LibraryData(snapshot: "new", items: [], extensions: [added])
    let install = Installation(directory: FileManager.default.temporaryDirectory.appending(path: ".pi/agent"))
    var reads = 0
    var refresh: RefreshCoordinator!
    refresh = RefreshCoordinator(install) { scan in
        reads += 1
        if scan {
            await refresh.loadLibrary()
            return scanned
        }
        if reads == 1 {
            let selected = await refresh.loadLibrary(scanFirst: true)
            assert(selected == added)
            return LibraryData(snapshot: "old", items: [], extensions: [])
        }
        throw Installation.Failure(message: "Unavailable")
    }
    defer { refresh = nil }
    refresh.askPi { false }
    refresh.resign()
    assert(!refresh.activate() && refresh.revision == 1)
    refresh.askPi { true }
    refresh.resign()
    assert(refresh.activate() && !refresh.activate() && refresh.revision == 2)
    await refresh.loadLibrary()
    assert(refresh.library.value == scanned && reads == 2)
    await refresh.loadLibrary()
    assert(refresh.library.value == scanned && refresh.library.error == "Showing previous data. Unavailable")
}

@MainActor private func testHomeUpdate() async {
    let fm = FileManager.default
    let home = fm.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? fm.removeItem(at: home) }
    let directory = home.appending(path: ".pi/agent")
    let script = home.appending(path: "projects/vibes/scripts/home-vibes")
    do {
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        try fm.createDirectory(at: script.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"packages":["~/projects/vibes"]}"#.utf8).write(to: directory.appending(path: "settings.json"))
        let command = """
        #!/bin/bash
        [[ $1 == update && $VIBES_APP_PATH == "\(Bundle.main.bundleURL.path)" && $HOME/.pi/agent == "$PI_CODING_AGENT_DIR" ]] || exit 2
        echo '{"updater":"home","finishedAt":"today","ok":true}' > "$PI_CODING_AGENT_DIR/vibes-update.json"
        echo 'Updated Vibes.app.' >&2
        """
        try Data(command.utf8).write(to: script)
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
        let setup = Setup(directory: directory)
        await setup.startup.run {
            await setup.updateNow()
            assert(setup.installation.update == nil)
            return Data()
        }
        await setup.updateNow()
        assert(setup.update?.ok == true && !setup.updating && setup.verification == .invalidated)
        assert(setup.updateMessage == "Updated Vibes.app.")
        try Data("#!/bin/bash\necho 'Already running.' >&2; exit 75\n".utf8).write(to: script)
        await setup.updateNow()
        assert(setup.updateMessage == "Already running." && setup.canUpdate)
    } catch { fatalError(error.localizedDescription) }
}
