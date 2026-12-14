import AppKit
import Foundation
import SwiftUI

@MainActor @main struct Tests {
    static func main() async throws {
        try await testModelStore()
        testPreviewPlayer()
        testBrowserState()
        try testInstructions()
        try testInstructionDiff()
        try testInstructionComparison()
        try testAgentRoles()
        await testWorkflows()
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appending(path: UUID().uuidString)
        let directory = home.appending(path: ".pi/agent", directoryHint: .isDirectory)
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: home) }
        try await testInstallation(directory)
        let setup = Setup(directory: directory)
        await setup.refresh()
        testNavigation(setup)
        try testAgentNavigation(setup)
        try await testFeatures(setup)
        testFindTargetsVisiblePage(Setup(directory: directory))
        if CommandLine.arguments.contains("--pi") {
            try await testLibrary(directory.appending(path: "scratch/.pi/agent"))
            try await testModels(setup)
        }
        print("Mac app tests passed")
    }

    static func testInstallation(_ directory: URL) async throws {
        let fm = FileManager.default
        func launch() -> Setup { Setup(directory: directory) }
        let setup = launch()
        let root = setup.installation.root
        assert(!setup.installed && setup.onboarding)
        await setup.refresh()
        assert(!setup.installed)
        try fm.createDirectory(at: root.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: root, withDestinationURL: URL(filePath: fm.currentDirectoryPath))
        assert(launch().installationState == .missing)
        let settings = directory.appending(path: "settings.json")
        try Data(#"{"packages":["../../projects/vibes"]}"#.utf8).write(to: settings)
        assert(launch().installed)
        let link = setup.installation.home.appending(path: ".local/bin/vibes")
        try fm.createDirectory(at: link.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: link, withDestinationURL: setup.installation.script)
        assert(setup.installation.root.path == URL(filePath: fm.currentDirectoryPath).resolvingSymlinksInPath().path)
        try Data(#"{"packages":[{"source":"~/projects/vibes"}]}"#.utf8).write(to: settings)
        let state = directory.appending(path: "vibes-home-bootstrap")
        try Data("\(getpid()):Pi and Vibes\n".utf8).write(to: state)
        await setup.refresh()
        assert(!setup.installed && setup.installationState == .running("Pi and Vibes"))
        try Data("0:Pi and Vibes\n".utf8).write(to: state)
        let retry = launch()
        assert(!retry.installed && retry.installationState == .stopped("Pi and Vibes"))
        try Data("connect\n".utf8).write(to: state)
        await setup.refresh()
        assert(setup.installed && setup.onboarding && launch().installationState == .connect)
        setup.skipConnection()
        assert(!setup.onboarding && !launch().onboarding)
        try Data("connect\n".utf8).write(to: state)
        let handoff = launch()
        try Data("\(getpid()):Node\n".utf8).write(to: state)
        handoff.skipConnection()
        assert(handoff.installationState == .running("Node") && launch().installationState == .running("Node"))
        try Data("connect\n".utf8).write(to: state)
        await handoff.refresh()
        try fm.removeItem(at: state)
        await handoff.refresh()
        assert(!handoff.onboarding)
        await setup.refresh()
        assert(setup.installed && setup.page == .overview && setup.featureStore.problem == nil)
        let record = directory.appending(path: "vibes-update.json")
        for result in [nil, "invalid", #"{"finishedAt":"today","ok":false}"#, #"{"finishedAt":"today","ok":true}"#] {
            if let result { try Data(result.utf8).write(to: record) }
            let reopened = launch()
            assert(reopened.update == nil)
            assert(reopened.installed && reopened.page == .overview && !reopened.onboarding)
        }
        try Data(#"{"updater":"home","finishedAt":"today","ok":false}"#.utf8).write(to: record)
        assert(launch().update?.ok == false)
        try fm.removeItem(at: record)
    }

    static func testNavigation(_ setup: Setup) {
        func feature(_ name: String) -> Feature { setup.feature(name)! }
        let pages = Page.allCases
        assert(pages.compactMap { $0.shortcut(lastAgent: .mainAgent) }.sorted() == Array("0123456789"))
        assert(Page.overview.shortcut(lastAgent: .mainAgent) == "1" && Page.maintenance.shortcut(lastAgent: .mainAgent) == "0")
        for (page, next) in zip(pages, pages.dropFirst() + [.overview]) {
            assert(page.adjacent() == next)
            assert(next.adjacent(backwards: true) == page)
        }
        assert(Phase.startup.adjacent() == .working && Phase.working.adjacent() == .finished)
        assert(Phase.finished.adjacent() == .startup && Phase.startup.adjacent(backwards: true) == .finished)
        let rows = ["a", "b", "c"]
        assert(rows.moving(from: "a", backwards: true) == "a")
        assert(rows.moving(from: "b", backwards: false) == "c")
        assert(rows.moving(from: "c", backwards: false) == "c")
        assert(rows.moving(from: nil, backwards: true) == "c")
        assert(rows.moving(from: "filtered out", backwards: false) == "a")
        assert([String]().moving(from: nil, backwards: true) == nil)

        func index() -> [BrowserSection] { setup.browserSections(on: .features, query: setup.browser.featureQuery) }
        let sections = index()
        let allRows = sections.flatMap(\.rows)
        assert(sections.map(\.title) == pages.filter { !$0.ids.isEmpty }.map(\.rawValue))
        assert(allRows.map(\.id).sorted() == setup.features.map(\.id).sorted())
        for page in [Page.appearance, .capabilities, .mainAgent, .delegation, .autonomy, .shortcuts, .system] {
            let rows = setup.browserSections(on: page, query: "").flatMap(\.rows)
            let expected = page == .appearance ? Appearance.previewIDs : page.ids
            assert(!rows.isEmpty && rows.map(\.id).sorted() == expected.sorted())
            for row in rows {
                let same = allRows.first { $0.id == row.id }
                assert(row.feature == setup.feature(row.id) && row.title == same?.title)
            }
        }
        assert(setup.browserSections(on: .shortcuts, query: " /PASTE ").flatMap(\.rows).map(\.id) == ["raw-paste"])
        assert(setup.browserSections(on: .system, query: "startup checks").flatMap(\.rows).map(\.id) == ["vibes-check"])
        assert(setup.browserSections(on: .appearance, query: "queue-steer").flatMap(\.rows).map(\.id) == ["queue-steer"])
        setup.browser.featureQuery = "tmux"
        setup.browser.personalOnly = true
        assert(index().isEmpty)
        assert(Page.mainAgent.shortcut(lastAgent: .mainAgent) == "5")
        assert(Page.delegation.ids == ["subagents", "amp-orbs"])
        assert(Page.autonomy.ids.contains("send-approval"))
        assert(Page.mainAgent.ids.contains("read-agent-instructions"))
        setup.browser.featureQuery = ""
        setup.browser.personalOnly = false
        assert(pages.flatMap(\.ids).sorted() == setup.features.map(\.id).sorted())
        setup.browser.previewQuery = "hud"
        setup.browser.openFeature(feature("cachemire"))
        assert(setup.page == .appearance && setup.browser.previewQuery.isEmpty && setup.browser.previewPhase == .finished)
        assert(setup.browser.selections[.appearance] == "cachemire")
        setup.browser.browse(.skills)
        setup.page = .overview
        assert(setup.browser.libraryLink == nil)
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
        setup.browser.modelQuery = "other"
        setup.browser.openFeature(feature("codex-provider"))
        assert(setup.page == .models && setup.browser.modelQuery.isEmpty && setup.browser.selections[.models] == "codex-provider")
        assert(setup.browserSections(on: .models, query: " /persistent ").flatMap(\.rows).map(\.id) == ["codex-provider"])
        assert(feature("continue-shortcut").group == .shortcuts && feature("files-widget").group == .shortcuts)
        for id in ["codex-provider", "agent-skills", "amp-orbs", "mcp-broker"] { assert(!feature(id).enabled) }
        setup.browser.featureQuery = "/codex-provider usage"
        assert(index().flatMap(\.rows).map(\.id) == ["codex-provider"])
        setup.browser.featureQuery = ""
    }

    static func testFeatures(_ setup: Setup) async throws {
        let fm = FileManager.default
        let directory = setup.installation.directory
        let config = directory.appending(path: "vibes.json")
        func feature(_ name: String) -> Feature { setup.feature(name)! }
        await setup.refreshes.loadTools()
        let tools = setup.tools!
        assert(tools.details("ui-harness", piComputerEnabled: false).helper == .notBuilt)
        for id in Page.capabilities.ids + Page.skills.ids + Page.allCases.filter(\.isAgent).flatMap(\.ids) + Page.shortcuts.ids {
            assert(setup.feature(id) != nil)
            let capability = tools.details(id, piComputerEnabled: false)
            assert(!capability.instructions.isEmpty && !capability.example.isEmpty)
            if id == "continue-shortcut" { assert(!capability.keys.isEmpty && capability.command == nil) }
            else if Page.shortcuts.ids.contains(id) { assert(capability.command == feature(id).action) }
            if id == "queue-steer" { assert(capability.instructions.contains("/reload") && !capability.keys.isEmpty) }
            for need in capability.prerequisites {
                if let installer = need.installer {
                    let command = Bundle.main.resourceURL!.appending(path: "Vibes.app/Contents/Resources/\(installer).command")
                    assert(fm.isExecutableFile(atPath: command.path))
                }
            }
        }
        assert(tools.details("voice", piComputerEnabled: false).permissions == [.microphone])

        let partial = Setup(directory: directory.appending(path: "partial/.pi/agent"))
        let lib = partial.installation.root.appending(path: "lib")
        try fm.createDirectory(at: lib, withIntermediateDirectories: true)
        let helper = """
        export const uiHarnessBuilt = () => true;
        export const helperAppPath = () => '/Applications/Example.app';
        """
        try helper.write(to: lib.appending(path: "ui-harness.ts"), atomically: true, encoding: .utf8)
        await partial.refreshes.loadTools()
        let harness = partial.tools!.details("ui-harness", piComputerEnabled: false)
        assert(harness.helper?.app?.path == "/Applications/Example.app" && harness.permissions == [.accessibility, .screen])
        let unknown = partial.tools!.details("pi-computer-use", piComputerEnabled: false)
        assert(unknown.helper == .unavailable && unknown.prerequisites.isEmpty)
        assert(!fm.fileExists(atPath: config.path))
        await setup.startup.run {
            try Data(#"{"features":{"browser":false}}"#.utf8).write(to: config)
            await setup.refresh()
            try fm.removeItem(at: config)
            await setup.refresh()
            assert(setup.checking)
            return Data()
        }
        assert(setup.verification == .invalidated)
        await setup.startup.run { Data() }
        assert(feature("browser").defaultEnabled && feature("browser").choice == .default)
        func toggleBrowser(_ value: Bool) async {
            setup.set(feature("browser"), feature("browser").choice(for: value))
            assert(feature("browser").enabled == value)
            assert(feature("browser").replaced == (!value && feature("ui-harness").enabled))
            await setup.refresh()
        }
        await toggleBrowser(false)
        assert(setup.verification == .invalidated && setup.featureStore.state == .saved)
        assert(feature("browser").defaultEnabled && feature("browser").choice == .off)
        setup.browser.personalOnly = true
        assert(setup.browserSections(on: .features, query: "").flatMap(\.rows).map(\.id) == ["browser"])
        setup.browser.personalOnly = false
        await toggleBrowser(true)
        assert(feature("browser").choice == .default)
        setup.toggle("browser")
        assert(!feature("browser").enabled && setup.featureStore.state == .saving)
        setup.toggle("voice")
        setup.toggle("browser")
        assert(feature("browser").enabled && !feature("voice").enabled)
        await setup.refresh()
        let persistedFeatures = try await setup.installation.features()
        assert(setup.featureStore.state != .saving && setup.features == persistedFeatures)
        assert(feature("browser").choice == .default && feature("voice").choice == .off)
        setup.set(feature("ui-harness"), .on)
        await setup.refresh()
        assert(feature("browser").replaced && !feature("browser").enabled)
        await toggleBrowser(true)
        assert(feature("browser").choice == .on && !feature("browser").defaultEnabled)
        assert(feature("browser").bundleEnabled && !feature("ui-harness").bundleEnabled)
        await toggleBrowser(false)
        assert(feature("browser").replaced && feature("browser").choice == .default)
        await toggleBrowser(true)
        let external = #"{"keepModels":["example"],"features":{"browser":true,"ui-harness":true,"voice":false,"files-widget":false}}"#
        try Data(external.utf8).write(to: config)
        setup.set(feature("browser"), .default)
        await setup.refresh()
        assert(feature("browser").replaced && !feature("voice").enabled)
        struct Preferences: Decodable {
            let features: [String: Bool]
            let keepModels: [String]
        }
        let saved = try JSONDecoder().decode(Preferences.self, from: Data(contentsOf: config))
        assert(saved.features == ["ui-harness": true, "voice": false, "files-widget": false])
        assert(saved.keepModels == ["example"])
        let invalid = Data(#"{"features":{"future":true}}"#.utf8)
        try invalid.write(to: config)
        setup.set(feature("browser"), .off)
        setup.set(feature("voice"), .on)
        let store = setup.featureStore
        var prompts = 0
        let cancelled = await store.confirmQuit {
            assert(store.problem != nil)
            prompts += 1
            return prompts == 1 ? .retry : .cancel
        }
        assert(!cancelled && prompts == 2 && store.hasUnsavedChanges)
        let discard = await store.confirmQuit { .discard }
        assert(discard)
        let untouched = try Data(contentsOf: config)
        assert(untouched == invalid && setup.featureStore.problem != nil && !setup.features.isEmpty)
        assert(feature("browser").choice == .off && feature("voice").choice == .on)
        try Data(external.utf8).write(to: config)
        await setup.refresh()
        let afterReturn = try Data(contentsOf: config)
        assert(afterReturn == Data(external.utf8))
        let retried = await store.confirmQuit {
            prompts += 1
            assert(prompts == 3)
            return .retry
        }
        assert(retried && !store.hasUnsavedChanges)
        let recovered = try await setup.installation.features()
        assert(setup.featureStore.problem == nil && setup.features == recovered)
        assert(feature("browser").choice == .off && feature("voice").choice == .on)

        setup.set(feature("voice"), .off)
        assert(store.state == .saving)
        let savedOnQuit = await store.confirmQuit { fatalError("Prompted before saving") }
        assert(savedOnQuit && store.state == .saved)
        let persisted = try JSONDecoder().decode(Preferences.self, from: Data(contentsOf: config))
        assert(persisted.features["voice"] == false)
    }

    static func testModels(_ setup: Setup) async throws {
        struct Settings: Codable {
            let defaultProvider, defaultModel, theme: String
            let enabledModels: [String]?
            var modelThinkingLevels: [String: String]?
        }

        let install = setup.installation
        let file = install.directory.appending(path: "settings.json")
        func read() throws -> Settings { try JSONDecoder().decode(Settings.self, from: Data(contentsOf: file)) }
        func reject(_ change: ModelEdit) async throws {
            let before = try Data(contentsOf: file)
            do {
                _ = try await install.modelSettings(change)
                assertionFailure("Unexpectedly accepted \(change)")
            } catch is Installation.Failure {
                let after = try Data(contentsOf: file)
                assert(before == after)
            }
        }

        let original = Settings(defaultProvider: "one", defaultModel: "alpha", theme: "light",
                                enabledModels: ["one/alpha:high", "two/beta", "three/*"])
        try JSONEncoder().encode(original).write(to: file)
        await setup.modelStore.refresh()
        let initial = setup.modelStore.settings!
        assert(initial.current == "one/alpha" && initial.rows[0].model?.level == "high")
        assert(initial.choices == ["one/alpha", "two/beta"])
        let models = initial.sections(matching: "")
        assert(models.count == 1 && models[0].rows.map(\.id) == ["0", "1", "2"])
        assert(models[0].rows.map(\.symbol) == ["star.fill", nil, nil])
        assert(models[0].title == "Scoped models" && models[0].action?.id == ModelSettings.addID)
        assert(BrowserRows(models, selected: nil).ids.last == ModelSettings.addID)
        assert(initial.sections(matching: "  TWO/BETA ").flatMap(\.rows).map(\.id) == ["1"])
        assert(initial.sections(matching: "three/*").flatMap(\.rows).map(\.id) == ["2"])
        assert(initial.sections(matching: "not a scoped model").isEmpty)
        try await setup.modelStore.save(.modelThinking("low", for: "one/alpha")).value
        let pinned = setup.modelStore.settings!
        assert(!setup.modelStore.saving && setup.modelStore.error == nil && initial != pinned)
        assert(pinned.rows[0].model?.level == "low")
        let model = try await install.modelSettings(.model("two/beta"))
        assert(model.current == "two/beta" && model.rows[0].model?.level == nil)
        assert(model.sections(matching: "default").flatMap(\.rows).map(\.id) == ["0"])
        assert(model.patterns == ["two/beta", "one/alpha:low", "three/*"])
        let level = try await install.modelSettings(.modelThinking("medium", for: "two/beta"))
        assert(level.rows[0].model?.level == "medium")
        let thinking = try await install.modelSettings(.thinking("low"))
        assert(thinking.thinking == "low")
        let persisted = try read()
        assert(persisted.defaultProvider == "two" && persisted.defaultModel == "beta")
        assert(persisted.enabledModels == ["two/beta", "one/alpha:low", "three/*"])
        assert(persisted.modelThinkingLevels == ["two/beta": "medium"])
        assert(persisted.theme == "light")
        let inherited = try await install.modelSettings(.modelThinking("", for: "two/beta"))
        assert(inherited.rows[0].model?.level == nil)
        let cleared = try await install.modelSettings(.modelThinking("", for: "one/alpha"))
        let reset = try read()
        assert(reset.enabledModels == ["two/beta", "one/alpha", "three/*"])
        assert(reset.modelThinkingLevels == nil)
        assert(cleared.rows.last?.pattern == "three/*" && cleared.rows.last?.name == nil)
        let edited = ["three/*", "two/beta", "custom/lab:high"]
        let scoped = try await install.modelSettings(.scope(edited, original: cleared.patterns))
        assert(scoped.patterns == edited && scoped.rows.last?.model?.level == "high")
        assert(scoped.current == "two/beta" && scoped.thinking == "low")
        assert(scoped.sections(matching: "")[0].rows.map(\.id) == ["1", "2", "0"])
        assert(scoped.sections(matching: "three/*")[0].rows.map(\.id) == ["0"])
        let draft = ModelScopeDraft(scoped, selected: 2)
        assert(!draft.changed && draft.selected == 1)
        assert(draft.patterns == ["two/beta", "custom/lab:high", "three/*"])
        draft.move(-1)
        assert(draft.selected == 1)
        draft.selected = 0
        draft.move(1)
        assert(draft.selected == 0 && !draft.changed)
        draft.add("personal/extra")
        draft.move(-1)
        assert(draft.selected == 2 && draft.changed)
        let saved = await draft.save(in: setup.modelStore)
        assert(saved)
        let updated = try read()
        assert(updated.enabledModels == ["two/beta", "custom/lab:high", "personal/extra", "three/*"])
        let reloaded = try await install.modelSettings()
        assert(reloaded.rows[2].model?.personal == true)
        assert(reloaded.sections(matching: "extra")[0].rows[0].subtitle?.contains("Personal") == true)
        try await reject(.scope([], original: cleared.patterns))
        _ = try await install.modelSettings(.scope(edited, original: reloaded.patterns))
        let chosen = try await install.modelSettings(.model("custom/lab"))
        assert(chosen.patterns == ["custom/lab:high", "two/beta", "three/*"])
        let all = try await install.modelSettings(.scope([], original: chosen.patterns))
        assert(all.rows.isEmpty)
        assert(all.sections(matching: "").flatMap(\.items).map(\.id) == [ModelSettings.addID])
        let empty = try read()
        assert(empty.enabledModels == nil && empty.theme == "light")
        await setup.modelStore.loadCatalog()
        let astra = "openai-codex/gpt-6.3-astra"
        assert(setup.modelStore.catalog.value!.contains(astra))
        let scopedAstra = try await install.modelSettings(.scope([
            astra + ":max", "openai/gpt-6.3-astra", "openai-codex/gpt-6.1-sol", "openai-codex/*"
        ], original: all.patterns))
        await setup.modelStore.refresh()
        var prompted = false
        setup.modelStore.adjustThinking(at: 0, backwards: false, codexEnabled: true) { prompted = true }
        assert(prompted && !setup.modelStore.saving && setup.modelStore.settings == scopedAstra)
        let levels = scopedAstra.levels
        assert(scopedAstra.sections(matching: "/persistent").flatMap(\.rows).map(\.id) == ["0"])
        assert(scopedAstra.rows[0].stops(levels, codexEnabled: true) == levels + ["persistent"])
        assert(scopedAstra.rows[0].stops(levels, codexEnabled: false) == levels)
        assert(scopedAstra.rows.dropFirst().allSatisfy { $0.stops(levels, codexEnabled: true) == levels })

        try await reject(.modelThinking("persistent", for: astra))

        let opus = "claude-opus-5-5"
        let source = "claude-code/" + opus, alternate = "anthropic/" + opus
        let sol = "openai-codex/gpt-6.1-sol"
        let prefs = Settings(defaultProvider: "claude-code", defaultModel: opus, theme: "light",
                             enabledModels: [source + ":high", "custom/*", sol],
                             modelThinkingLevels: [alternate: "low", sol: "medium"])
        try JSONEncoder().encode(prefs).write(to: file)
        let options = try await install.modelSettings()
        assert(options.rows[0].model?.providers.contains("anthropic") == true)
        assert(options.rows[0].model?.personal == false && options.rows[0].model?.level == "high")
        assert(options.rows[1].model?.providers == nil && options.rows[2].model?.provider == "openai-codex")
        let switched = try await install.modelSettings(.provider("anthropic", for: source))
        assert(switched.current == alternate && switched.patterns == [alternate + ":high", "custom/*", sol])
        assert(switched.rows[0].model?.level == "high" && switched.rows[0].model?.providers.contains("claude-code") == true)
        let other = try await install.modelSettings(.provider("openai", for: sol))
        assert(other.current == alternate && other.patterns.last == "openai/gpt-6.1-sol:medium")
        let after = try read()
        assert(after.modelThinkingLevels == [alternate: "low", sol: "medium"])
        assert(after.theme == "light")
        let both = try await install.modelSettings(.scope([alternate, source], original: other.patterns))
        assert(both.rows[0].model?.providers.contains("claude-code") == false)
        try await reject(.provider("claude-code", for: alternate))
        try await reject(.provider("unknown", for: alternate))
        try Data("[".utf8).write(to: file)
        try await reject(.thinking("high"))
    }

    static func testFindTargetsVisiblePage(_ setup: Setup) {
        _ = NSApplication.shared
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 890, height: 630),
                              styleMask: .borderless, backing: .buffered, defer: false)
        let host = NSHostingView(rootView: Dashboard().environment(setup))
        window.contentView = host
        var targets: [Page] = []
        let browsers = Page.allCases.filter(\.searchable)
        let listeners = browsers.map { page in
            setup.browser.findRequests(for: page).sink { _ in targets.append(page) }
        }
        defer { listeners.forEach { $0.cancel() } }
        for page in browsers + browsers.reversed() {
            setup.page = page
            host.layoutSubtreeIfNeeded()
            window.display()
            let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command,
                                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                                        context: nil, characters: "f", charactersIgnoringModifiers: "f", isARepeat: false, keyCode: 3)!
            targets.removeAll()
            assert(window.performKeyEquivalent(with: event))
            assert(targets == [page], "Find did not reach \(page)")
        }
    }

    static func testLibrary(_ directory: URL) async throws {
        let fm = FileManager.default
        let install = Installation(directory: directory)
        let bundled = install.root.appending(path: "node_modules/mitsupi/skills/tmux/SKILL.md")
        let alias = directory.appending(path: "shared/SKILL.md")
        let skill = install.root.appending(path: "skills/example/SKILL.md")
        let personal = directory.appending(path: "SKILL.md")
        let prompt = install.root.appending(path: "prompts/check.md")
        let wrapper = install.root.appending(path: "extensions/wake.ts")
        for file in [bundled, alias, prompt, wrapper, skill] {
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        }
        try Data("---\ndescription: Read a terminal.\n---\n# Instructions".utf8).write(to: bundled)
        try Data().write(to: wrapper)
        try Data().write(to: skill)
        try fm.createSymbolicLink(at: alias, withDestinationURL: bundled)
        try Data("---\ndescription: Personal copy.\n---\n".utf8).write(to: personal)
        try Data("---\ndescription: Check a draft.\nargument-hint: '[draft]'\n---\n$1".utf8).write(to: prompt)
        let fallback = try await install.library()
        assert(fallback.snapshot == nil && fallback.items.allSatisfy { $0.loaded == nil })
        assert(fallback.items.contains { $0.command == "/check" })
        assert(fallback.items.contains { $0.command == "/skill:example" })

        func record(_ skill: URL) throws {
            let inventory: [String: Any] = [
                "schema": 1, "generatedAt": "2026-12-12T12:00:00Z", "context": ["sections": [
                    ["title": "Global AGENTS.md", "tokens": 123, "id": "context:personal"], ["title": "Missing estimate"]
                ]],
                "skills": [["name": "tmux", "path": skill.path, "loaded": true]],
                "extensions": [
                    ["path": "/local/demo/index.ts", "enabled": true],
                    ["path": "/other/demo.ts", "enabled": false, "source": "npm:demo"],
                    ["path": wrapper.path, "enabled": true, "source": install.root.path]
                ],
                "tools": [["name": "get_notes", "path": "/local/demo/index.ts"]],
                "commands": [["name": "check", "path": prompt.path, "kind": "prompt"],
                             ["name": "notes", "path": "/local/demo/index.ts", "kind": "extension"]]
            ]
            try JSONSerialization.data(withJSONObject: inventory)
                .write(to: directory.appending(path: "vibes-inventory.json"))
        }
        try record(alias)
        let setup = Setup(directory: directory)
        await setup.refreshes.loadLibrary()
        let data = setup.library!
        assert(data.context == [StartupSection(title: "Global AGENTS.md", tokens: 123, id: "context:personal")])
        let demo = data.extensions.first { $0.matches(.added, " /NOTES ") }!
        assert(demo.name == "demo" && demo.commands == ["/notes"] && demo.tools == ["get_notes"])
        assert(demo.feature == nil && !demo.matches(.vibes, "") && demo.status == "Loaded")
        let disabled = data.extensions.first { !$0.enabled }!
        assert(disabled.commands.isEmpty && disabled.status == "Disabled in Pi")
        let hook = data.extensions.first { $0.matches(.vibes, "") }!
        assert(hook.feature == "wake" && hook.status == "Enabled in Pi")
        assert(data.summary == "2 extensions, 0 skills, 0 prompts")
        let match = data.results("  TERMINAL ")
        assert(match.count == 1 && match[0].feature == "tmux" && match[0].source == "Vibes")
        assert(match[0].file?.resolvingSymlinksInPath().path == bundled.resolvingSymlinksInPath().path)
        let template = data.results("draft")
        assert(data.target(LibraryLink(kind: .prompts, name: nil)) == data.items.first(where: \.prompt)?.id)
        assert(data.target(LibraryLink(kind: .prompts, name: "/check")) == template.first?.id)
        assert(data.results("").contains { $0.prompt } && data.results("").contains { !$0.prompt })
        assert(template.count == 1 && template[0].hint == "[draft]" && template[0].command == "/check")
        assert(data.items.contains { $0.feature == "radius-api" && $0.loaded == false })
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        assert(CopyCommand.copy(match[0].command, to: board) && board.string(forType: .string) == "/skill:tmux")
        assert(CopyCommand.copy(template[0].command, to: board) && board.string(forType: .string) == "/check")
        try record(personal)
        await setup.refreshes.loadLibrary()
        let shadowed = setup.library!
        assert(data != shadowed && setup.libraryError == nil)
        assert(shadowed.results("", source: .added).map(\.name) == ["tmux"])
        assert(shadowed.addedCount == 1 && shadowed.results("", source: .vibes).filter(\.prompt).count == 1)
        let both = shadowed.results("tmux")
        assert(shadowed.target(LibraryLink(kind: .skills, name: "tmux")) == both.first { $0.loaded == true }?.id)
        assert(both.count == 2 && both[0].id != both[1].id)
        assert(both.contains { $0.loaded == true && $0.feature == nil && $0.source == "Personal" })
        assert(both.contains { $0.loaded == false && $0.feature == "tmux" })
        assert(!fm.fileExists(atPath: directory.appending(path: "vibes.json").path))
    }
}
