import AppKit
import Foundation

struct Feature: Decodable, Identifiable {
    let id: String
    let enabled, defaultEnabled, bundleEnabled, personal, replaced: Bool

    enum Choice: String {
        case `default`, on, off
    }

    var choice: Choice { personal ? (enabled ? .on : .off) : .default }

    func choice(for value: Bool) -> Choice {
        value == defaultEnabled ? .default : (value ? .on : .off)
    }
}

struct Update: Decodable {
    let updater, finishedAt: String
    let ok: Bool
    var date: String {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return (format.date(from: finishedAt) ?? ISO8601DateFormatter().date(from: finishedAt))?
            .formatted(date: .abbreviated, time: .shortened) ?? finishedAt
    }
}

struct Installation {
    let home: URL
    var directory: URL { home.appending(path: ".pi/agent", directoryHint: .isDirectory) }
    var script: URL {
        let linked = home.appending(path: ".local/bin/vibes").resolvingSymlinksInPath()
        if linked.path.hasSuffix("/scripts/home-vibes"), FileManager.default.isExecutableFile(atPath: linked.path) {
            return linked
        }
        return home.appending(path: "projects/vibes/scripts/home-vibes")
    }
    var root: URL { script.deletingLastPathComponent().deletingLastPathComponent() }
    var installed: Bool {
        // Building the app from a fresh checkout doesn't mean Pi has loaded the package yet.
        guard FileManager.default.isExecutableFile(atPath: script.path),
              let data = try? Data(contentsOf: directory.appending(path: "settings.json")),
              let settings = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let packages = settings["packages"] as? [Any] else { return false }
        return packages.contains { entry in
            guard let source = entry as? String ?? (entry as? [String: Any])?["source"] as? String else { return false }
            let path = source.hasPrefix("~/") ? home.appending(path: String(source.dropFirst(2))) : URL(filePath: source, relativeTo: directory)
            return path.resolvingSymlinksInPath().path == root.resolvingSymlinksInPath().path
        }
    }
    var update: Update? {
        guard let data = try? Data(contentsOf: directory.appending(path: "vibes-update.json")),
              let update = try? JSONDecoder().decode(Update.self, from: data), update.updater == "home" else { return nil }
        return update
    }

    // Finder does not load the user's shell configuration. Prefer the checkout's nvm major.
    var environment: [String: String] {
        var env = ProcessInfo.processInfo.environment
        let home = self.home.path
        let versions = home + "/.nvm/versions/node"
        let major = try? String(contentsOf: root.appending(path: ".node-version"), encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let nodes = (try? FileManager.default.contentsOfDirectory(atPath: versions)) ?? []
        let node = nodes.filter { $0.hasPrefix("v\(major ?? "").") }
            .max { $0.compare($1, options: .numeric) == .orderedAscending }
        var paths = [home + "/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin"]
        if let node { paths.insert("\(versions)/\(node)/bin", at: 0) }
        env["PATH"] = paths.joined(separator: ":")
        env["PI_CODING_AGENT_DIR"] = directory.path
        return env
    }

    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    func run(_ arguments: [String]) async throws -> Data {
        try await Task.detached {
            let process = Process(), output = Pipe()
            process.executableURL = URL(filePath: "/usr/bin/env")
            process.arguments = arguments
            process.currentDirectoryURL = home
            process.environment = environment
            process.standardOutput = output
            process.standardError = output
            process.standardInput = FileHandle.nullDevice
            try process.run()
            let result = output.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            guard process.terminationStatus == 0 else {
                let message = String(decoding: result, as: UTF8.self)
                throw Failure(message: message.isEmpty ? "Command exited with status \(process.terminationStatus)." : message)
            }
            return result
        }.value
    }

    func features(_ change: [String] = []) async throws -> [Feature] {
        let bridge = Bundle.main.resourceURL!.appending(path: "features.mjs")
        let data = try await run(["node", bridge.path, root.path, directory.path] + change)
        return try JSONDecoder().decode([Feature].self, from: data)
    }
}

enum Page: String, CaseIterable {
    case overview = "Overview", appearance = "Interface", capabilities = "Capabilities"
    case skills = "Skills & Prompts", behaviour = "Behaviour", shortcuts = "Shortcuts", models = "Models", system = "System"
    case features = "All features", maintenance = "Maintenance"
    // The Go menu follows the sidebar, with 0 for the tenth section.
    private static let digits = Dictionary(uniqueKeysWithValues: zip(allCases, "1234567890"))
    var shortcut: Character? { Self.digits[self] }

    var icon: String {
        switch self {
        case .overview: "house"
        case .appearance: "rectangle.and.pencil.and.ellipsis"
        case .capabilities: "square.grid.2x2"
        case .skills: "books.vertical"
        case .shortcuts: "keyboard"
        case .system: "gearshape"
        case .behaviour: "arrow.triangle.branch"
        case .models: "cpu"
        case .features: "switch.2"
        case .maintenance: "wrench.and.screwdriver"
        }
    }
}

enum Step: Int, CaseIterable {
    case welcome, install, connect, appearance, capabilities, verify
    var next: Step? { Step(rawValue: rawValue + 1) }
    var back: Step { self == .connect ? .welcome : Step(rawValue: rawValue - 1) ?? .welcome }
}

@MainActor final class Setup: ObservableObject {
    let installation: Installation
    @Published var step: Step? { didSet { libraryLink = nil } }
    @Published var preview: TerminalSample?
    var sample: [String: String] { preview?.text ?? [:] }

    func loadSample(light: Bool) async {
        let url = Bundle.main.resourceURL!.appending(path: "preview.mjs")
        let args = ["node", url.path, installation.root.path] + (light ? ["--light"] : [])
        if let data = try? await installation.run(args),
           let values = try? JSONDecoder().decode(TerminalSample.self, from: data), !Task.isCancelled {
            preview = values
        }
    }

    func feature(_ id: String) -> Feature? { features.first { $0.id == id } }
    @Published var page: Page = .overview {
        didSet { if page != .skills { libraryLink = nil } }
    }
    @Published var libraryLink: LibraryLink?
    // Session-only selections. Changing pages should not write preferences.
    @Published var selections: [Page: String] = [:]
    @Published var previewPhase: Phase = .startup
    @Published var libraryFilter: LibraryFilter = .all
    @Published var libraryQuery = ""
    @Published var featureQuery = ""
    @Published var personalOnly = false

    func toggle(_ id: String) {
        guard !loading, !checking, let feature = feature(id) else { return }
        set(feature, feature.choice(for: !feature.enabled))
    }

    func browse(_ filter: LibraryFilter, name: String? = nil) {
        libraryQuery = ""
        libraryFilter = filter
        selections[.skills] = nil
        libraryLink = LibraryLink(filter: filter, name: name)
        if step == nil { page = .skills }
    }

    func backToStartup() {
        libraryLink = nil
        if step == nil { page = .appearance }
    }
    @Published var installed: Bool
    @Published var update: Update?
    @Published var features: [Feature] = []
    @Published var loading = false
    @Published var problem: String?
    @Published var changed = false
    @Published var checking = false
    @Published var checkPassed: Bool?
    @Published var output = ""
    @Published var launchError: String?
    var warnings: [String] {
        output.components(separatedBy: "\n").filter { $0.hasPrefix("WARNING:") }
    }
    var checkTitle: String {
        if checking { return "Checking Pi…" }
        guard let checkPassed else { return "Check your setup" }
        if !checkPassed { return "Pi reported a problem" }
        return warnings.isEmpty ? "Pi starts correctly" : "Pi started with warnings"
    }

    init(home: URL = FileManager.default.homeDirectoryForCurrentUser) {
        installation = Installation(home: home)
        installed = installation.installed
        update = installation.update
        step = installed && update != nil ? nil : .welcome
    }

    func refresh(_ change: [String] = []) async {
        guard !loading else { return }
        installed = installation.installed
        update = installation.update
        if installed && step == .install { step = .connect }
        guard installed else {
            if step != .install { step = .welcome }
            features = []
            return
        }
        loading = true
        defer { loading = false }
        do {
            let latest = try await installation.features(change)
            if !change.isEmpty || (!features.isEmpty && features != latest) {
                checkPassed = nil
                output = ""
                changed = true
            }
            features = latest
            problem = nil
        } catch {
            features = []
            problem = error.localizedDescription
        }
    }

    func set(_ feature: Feature, _ choice: Feature.Choice) {
        guard feature.choice != choice else { return }
        Task { await refresh([feature.id, choice.rawValue]) }
    }

    func check() async {
        guard !checking else { return }
        checking = true
        checkPassed = nil
        output = ""
        let original = features
        do {
            let data = try await installation.run([installation.script.path, "check"])
            output = String(decoding: data, as: UTF8.self)
            checkPassed = true
        } catch {
            output = error.localizedDescription
            checkPassed = false
        }
        if original != features { checkPassed = nil; output = "Settings changed. Run the check again." }
        checking = false
    }

    func open(_ command: String) {
        let url = Bundle.main.resourceURL!.appending(path: command + ".command")
        if !NSWorkspace.shared.open(url) { launchError = "Could not open \(command) in Terminal." }
    }
}

extension Feature: Equatable {}
