// Run with mac/test. The only config this process writes is inside its temporary directory.
import AppKit
import Foundation

@main struct Tests {
    @MainActor static func main() async throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appending(path: UUID().uuidString)
        let setup = Setup(home: home)
        let directory = setup.installation.directory
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: home) }
        let config = directory.appending(path: "vibes.json")
        let root = setup.installation.root
        assert(setup.step == .welcome)
        setup.step = .install
        await setup.refresh()
        assert(setup.step == .install)
        try fm.createDirectory(at: root.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: root, withDestinationURL: URL(filePath: fm.currentDirectoryPath))
        assert(root.path == home.appending(path: "projects/vibes").path)
        assert(!setup.installation.installed)
        let settings = directory.appending(path: "settings.json")
        try Data(#"{"packages":["../../projects/vibes"]}"#.utf8).write(to: settings)
        await setup.refresh()
        assert(setup.step == .connect && setup.problem == nil)
        assert(!feature("agent-skills").enabled && !feature("amp-orbs").enabled)
        let link = home.appending(path: ".local/bin/vibes")
        try fm.createDirectory(at: link.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: link, withDestinationURL: setup.installation.script)
        assert(setup.installation.root.path == URL(filePath: fm.currentDirectoryPath).resolvingSymlinksInPath().path)
        try Data(#"{"packages":[{"source":"~/projects/vibes"}]}"#.utf8).write(to: settings)
        let status = directory.appending(path: "vibes-update.json")
        try Data(#"{"finishedAt":"2026-12-12T12:00:00Z","ok":true}"#.utf8).write(to: status)
        assert(setup.installation.update == nil)
        try Data(#"{"updater":"home","finishedAt":"2026-12-12T12:00:00Z","ok":false}"#.utf8).write(to: status)
        assert(setup.installation.update?.ok == false && Setup(home: home).step == nil)
        let pages = Page.allCases
        assert(String(pages.compactMap(\.shortcut)) == "1234567890")
        assert(Page.overview.shortcut == "1" && Page.maintenance.shortcut == "0")
        for (page, next) in zip(pages, pages.dropFirst() + [.overview]) {
            assert(page.adjacent() == next)
            assert(next.adjacent(backwards: true) == page)
        }
        assert(Page.appearance.rawValue == "Interface" && Page.appearance.shortcut == "2")
        assert(Phase.startup.adjacent() == .working && Phase.working.adjacent() == .finished)
        assert(Phase.finished.adjacent() == .startup && Phase.startup.adjacent(backwards: true) == .finished)
        assert(LibraryFilter.all.adjacent() == .skills && LibraryFilter.skills.adjacent() == .prompts)
        assert(LibraryFilter.prompts.adjacent() == .all && LibraryFilter.all.adjacent(backwards: true) == .prompts)
        // Unlike Tab, arrows stop at the ends of the visible list.
        let rows = ["a", "b", "c"]
        assert(rows.moving(from: "a", backwards: true) == "a")
        assert(rows.moving(from: "b", backwards: false) == "c")
        assert(rows.moving(from: "c", backwards: false) == "c")
        assert(rows.moving(from: nil, backwards: true) == "c")
        assert(rows.moving(from: "filtered out", backwards: false) == "a")
        assert([String]().moving(from: nil, backwards: true) == nil)
        assert(Phase.allCases.moving(from: .working, backwards: true) == .startup)
        assert(LibraryFilter.allCases.moving(from: .skills, backwards: false) == .prompts)
        setup.selections[.behaviour] = "park"
        setup.libraryQuery = "other"
        setup.selections[.skills] = "previous"
        let sections = setup.featureSections(on: .features)
        assert(sections.map(\.page) == pages.filter { !$0.ids.isEmpty })
        let behaviour = setup.featureSections(on: .behaviour).flatMap(\.items)
        assert(!behaviour.isEmpty && behaviour.allSatisfy { $0.group == .behaviour })
        setup.featureQuery = "tmux"
        setup.personalOnly = true
        assert(setup.featureSections(on: .features).isEmpty)
        assert(setup.featureSections(on: .behaviour).flatMap(\.items) == behaviour)
        setup.featureQuery = ""
        setup.personalOnly = false
        let grouped = Page.allCases.flatMap(\.ids)
        assert(grouped.sorted() == setup.features.map(\.id).sorted())
        assert(Appearance.previewIDs.allSatisfy { setup.feature($0) != nil })
        assert(Phase.allCases == [.startup, .working, .finished])
        setup.step = .appearance
        setup.browse(.skills, name: "tmux")
        assert(setup.step == .appearance && setup.libraryLink?.name == "tmux")
        assert(setup.libraryQuery.isEmpty && setup.libraryFilter == .skills && setup.selections[.skills] == nil)
        assert(setup.selections[.behaviour] == "park")
        setup.backToStartup()
        assert(setup.step == .appearance && setup.libraryLink == nil)
        setup.step = nil
        setup.browse(.prompts, name: "/onboard")
        assert(setup.page == .skills && setup.libraryLink?.filter == .prompts && setup.libraryLink?.name == "/onboard")
        setup.backToStartup()
        assert(setup.page == .appearance && setup.libraryLink == nil)
        setup.browse(.skills)
        assert(setup.libraryLink?.filter == .skills && setup.libraryLink?.name == nil)
        setup.page = .overview
        assert(setup.libraryLink == nil)
        for stage in Phase.allCases {
            assert(Phase.showing("contextimate", in: stage) == .startup)
            for id in ["whimsical", "meantime", "queue-steer"] {
                assert(Phase.showing(id, in: stage) == .working)
            }
            for id in ["cachemire", "composer-predictions"] {
                assert(Phase.showing(id, in: stage) == .finished)
            }
            assert(Phase.showing("session-hud", in: stage) == stage)
        }
        assert(Phase.showing("traceline", in: .startup) == .working)
        assert(Phase.showing("traceline", in: .finished) == .finished)
        assert(feature("claude-code").group == .models && feature("codex-provider").group == .capabilities)
        assert(feature("wut").group == .behaviour && feature("tmux").group == .skills)
        assert(Set(Page.appearance.ids).isSubset(of: Appearance.previewIDs))
        let script = Bundle.main.resourceURL!.appending(path: "requirements.mjs")
        let data = try await setup.installation.run(["node", script.path, root.path])
        let helpers = try JSONDecoder().decode([String: String].self, from: data)
        let tools = LocalTools(setup.installation, helpers: helpers)
        assert(tools.checkedHelpers.contains("ui-harness") && tools.apps["ui-harness"] == nil)
        for id in Page.capabilities.ids + Page.skills.ids {
            assert(setup.feature(id) != nil)
            let capability = tools.details(id, piComputerEnabled: false)
            assert(!capability.instructions.isEmpty)
            for need in capability.prerequisites {
                if let installer = need.installer {
                    let command = Bundle.main.resourceURL!.appending(path: "Vibes.app/Contents/Resources/\(installer).command")
                    assert(fm.isExecutableFile(atPath: command.path))
                }
            }
        }
        let app = directory.appending(path: "Example.app")
        let built = LocalTools(setup.installation, helpers: ["ui-harness": app.path])
        let harness = built.details("ui-harness", piComputerEnabled: false)
        assert(harness.app == app && harness.permissions == [.accessibility, .screen])
        assert(built.details("voice", piComputerEnabled: false).permissions == [.microphone])
        assert(!fm.fileExists(atPath: config.path))
        func feature(_ name: String) -> Feature { setup.features.first { $0.id == name }! }
        assert(feature("browser").defaultEnabled && feature("browser").choice == .default)
        func toggleBrowser(_ value: Bool) async {
            await setup.refresh(["browser", feature("browser").choice(for: value).rawValue])
        }
        await toggleBrowser(false)
        assert(feature("browser").defaultEnabled && feature("browser").choice == .off)
        await toggleBrowser(true)
        assert(feature("browser").choice == .default)
        await setup.refresh(["ui-harness", "on"])
        assert(feature("browser").replaced && !feature("browser").enabled)
        await toggleBrowser(true)
        assert(feature("browser").choice == .on && !feature("browser").defaultEnabled)
        assert(feature("browser").bundleEnabled && !feature("ui-harness").bundleEnabled)
        assert(Step.connect.next == .appearance && Step.appearance.next == .capabilities)
        assert(Step.capabilities.next == .verify && Step.verify.back == .capabilities)
        await toggleBrowser(false)
        assert(feature("browser").replaced && feature("browser").choice == .default)
        await toggleBrowser(true)
        // Another editor adds a choice while the window is open.
        let external = #"{"keepModels":["example"],"features":{"browser":true,"ui-harness":true,"voice":false}}"#
        try Data(external.utf8).write(to: config)
        await setup.refresh(["browser", "default"])
        assert(feature("browser").replaced && !feature("voice").enabled)
        let saved = try JSONSerialization.jsonObject(with: Data(contentsOf: config)) as! [String: Any]
        assert(saved["features"] as? [String: Bool] == ["ui-harness": true, "voice": false])
        assert(saved["keepModels"] as? [String] == ["example"])
        let invalid = Data(#"{"features":{"future":true}}"#.utf8)
        try invalid.write(to: config)
        await setup.refresh(["browser", "off"])
        let untouched = try Data(contentsOf: config)
        assert(untouched == invalid && setup.problem != nil && setup.features.isEmpty)
        setup.checkPassed = true
        setup.output = "WARNING: A connector has no tools\nPi started cleanly."
        assert(setup.checkTitle == "Pi started with warnings")
        setup.checkPassed = false
        assert(setup.checkTitle == "Pi reported a problem")
        if CommandLine.arguments.contains("--pi") {
            try await testLibrary(directory.appending(path: "scratch"))
            let file = directory.appending(path: "settings.json")
            let patterns = ["one/alpha:high", "two/beta", "three/*"]
            let original: [String: Any] = ["enabledModels": patterns, "defaultProvider": "one", "defaultModel": "alpha", "theme": "light"]
            try JSONSerialization.data(withJSONObject: original).write(to: file)
            let initial = try await setup.installation.modelSettings()
            assert(initial.current == "one/alpha" && initial.override == "high")
            assert(initial.choices == ["one/alpha", "two/beta"])
            let pinned = try await setup.installation.modelSettings(["modelThinking", "low", "one/alpha"])
            assert(pinned.override == "low")
            let model = try await setup.installation.modelSettings(["model", "two/beta"])
            assert(model.current == "two/beta" && model.override == nil)
            let level = try await setup.installation.modelSettings(["modelThinking", "medium", "two/beta"])
            assert(level.override == "medium")
            let thinking = try await setup.installation.modelSettings(["thinking", "low"])
            assert(thinking.thinking == "low")
            let persisted = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
            assert(persisted["defaultProvider"] as? String == "two" && persisted["defaultModel"] as? String == "beta")
            assert(persisted["enabledModels"] as? [String] == ["one/alpha:low", "two/beta", "three/*"])
            assert(persisted["modelThinkingLevels"] as? [String: String] == ["two/beta": "medium"])
            assert(persisted["theme"] as? String == "light")
            let inherited = try await setup.installation.modelSettings(["modelThinking", "", "two/beta"])
            assert(inherited.override == nil)
            _ = try await setup.installation.modelSettings(["modelThinking", "", "one/alpha"])
            let reset = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
            assert(reset["enabledModels"] as? [String] == ["one/alpha", "two/beta", "three/*"])
            assert(reset["modelThinkingLevels"] == nil)
            try Data("[".utf8).write(to: file)
            do {
                _ = try await setup.installation.modelSettings(["thinking", "high"])
                assertionFailure("Invalid Pi settings must not be overwritten")
            } catch is Installation.Failure {}
            let contents = try Data(contentsOf: file)
            assert(contents == Data("[".utf8))
        }
        print("Setup and feature tests passed")
    }

    @MainActor static func testLibrary(_ home: URL) async throws {
        let fm = FileManager.default
        let install = Installation(home: home)
        let directory = install.directory
        let bundled = install.root.appending(path: "node_modules/mitsupi/skills/tmux/SKILL.md")
        let alias = directory.appending(path: "shared/SKILL.md")
        let personal = directory.appending(path: "SKILL.md")
        let prompt = install.root.appending(path: "prompts/check.md")
        let skill = install.root.appending(path: "skills/writing/SKILL.md")
        for file in [bundled, alias, prompt, skill] {
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        }
        try Data("---\ndescription: Read a terminal.\n---\n# Instructions".utf8).write(to: bundled)
        try fm.createSymbolicLink(at: alias, withDestinationURL: bundled)
        try Data("---\ndescription: Personal copy.\n---\n".utf8).write(to: personal)
        try Data("---\ndescription: Check a draft.\nargument-hint: '[draft]'\n---\n$1".utf8).write(to: prompt)
        try Data("---\ndescription: Review a draft.\n---\n".utf8).write(to: skill)
        let fallback = try await install.library()
        assert(fallback.items.contains { $0.command == "/skill:writing" && $0.source == "Vibes" })
        assert(fallback.snapshot == nil && fallback.items.allSatisfy { $0.loaded == nil })
        assert(fallback.items.contains { $0.command == "/check" })

        func record(_ skill: URL) throws {
            let inventory: [String: Any] = [
                "schema": 1, "generatedAt": "2026-12-12T12:00:00Z", "context": ["sections": []],
                "skills": [["name": "tmux", "path": skill.path, "loaded": true]],
                "commands": [["name": "check", "path": prompt.path, "kind": "prompt"]]
            ]
            try JSONSerialization.data(withJSONObject: inventory)
                .write(to: directory.appending(path: "vibes-inventory.json"))
        }
        try record(alias)
        let data = try await install.library()
        let match = data.results(.skills, "TERMINAL")
        assert(match.count == 1 && match[0].feature == "tmux" && match[0].source == "Vibes")
        assert(match[0].file?.resolvingSymlinksInPath().path == bundled.resolvingSymlinksInPath().path)
        assert(data.results(.prompts, "terminal").isEmpty && data.items.first?.prompt == false)
        let template = data.results(.prompts, "draft")
        assert(template.count == 1 && template[0].hint == "[draft]" && template[0].command == "/check")
        assert(data.items.contains { $0.feature == "radius-api" && $0.loaded == false })
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        assert(match[0].copyCommand(to: board) && board.string(forType: .string) == "/skill:tmux")
        assert(template[0].copyCommand(to: board) && board.string(forType: .string) == "/check")
        try record(personal)
        let shadowed = try await install.library()
        let both = shadowed.results(.all, "tmux")
        assert(both.count == 2 && both[0].id != both[1].id)
        assert(both.contains { $0.loaded == true && $0.feature == nil && $0.source == "Personal" })
        assert(both.contains { $0.loaded == false && $0.feature == "tmux" })
        assert(!fm.fileExists(atPath: directory.appending(path: "vibes.json").path))
    }
}
