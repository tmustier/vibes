import Foundation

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

enum InstallationState: Equatable {
    case missing, running(String), stopped(String), connect, installed

    init(installed: Bool, marker: URL) {
        guard let line = try? String(contentsOf: marker, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines) else {
            self = installed ? .installed : .missing
            return
        }
        if line == "connect" { self = installed ? .connect : .missing; return }
        let parts = line.split(separator: ":", maxSplits: 1)
        guard parts.count == 2, let pid = Int32(parts[0]) else { self = .stopped("installation"); return }
        let stage = String(parts[1])
        self = pid > 0 && kill(pid, 0) == 0 ? .running(stage) : .stopped(stage)
    }
}

struct Installation {
    let directory: URL
    var home: URL { directory.deletingLastPathComponent().deletingLastPathComponent() }
    var script: URL {
        let linked = home.appending(path: ".local/bin/vibes").resolvingSymlinksInPath()
        if linked.path.hasSuffix("/scripts/home-vibes"), FileManager.default.isExecutableFile(atPath: linked.path) {
            return linked
        }
        return home.appending(path: "projects/vibes/scripts/home-vibes")
    }
    var root: URL { script.deletingLastPathComponent().deletingLastPathComponent() }
    func matchesCheckout(_ source: String) -> Bool {
        let path = source.hasPrefix("~/") ? home.appending(path: String(source.dropFirst(2))) : URL(filePath: source, relativeTo: directory)
        return path.resolvingSymlinksInPath().path == root.resolvingSymlinksInPath().path
    }

    // A checkout alone doesn't mean Pi has loaded the package.
    private var installed: Bool {
        guard FileManager.default.isExecutableFile(atPath: script.path),
              let data = try? Data(contentsOf: directory.appending(path: "settings.json")),
              let settings = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let packages = settings["packages"] as? [Any] else { return false }
        return packages.contains { entry in
            guard let source = entry as? String ?? (entry as? [String: Any])?["source"] as? String else { return false }
            return matchesCheckout(source)
        }
    }
    private var marker: URL { directory.appending(path: "vibes-home-bootstrap") }
    var state: InstallationState { InstallationState(installed: installed, marker: marker) }

    func skipConnection() throws {
        guard state == .connect else { return }
        try FileManager.default.removeItem(at: marker)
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

    func bridge<T: Decodable>(_ name: String, _ arguments: [String]) async throws -> T {
        let script = Bundle.main.resourceURL!.appending(path: name + ".mjs")
        let data = try await run(["node", script.path] + arguments)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func features(_ edit: (id: String, choice: Feature.Choice)? = nil) async throws -> [Feature] {
        let change = edit.map { [$0.id, $0.choice.rawValue] } ?? []
        return try await bridge("features", [root.path, directory.path] + change)
    }
}

enum PrerequisiteState {
    case idle, confirming(Prerequisite), awaitingRecheck(String)

    var confirmation: Prerequisite? {
        if case .confirming(let need) = self { return need }
        return nil
    }

    mutating func dismiss() {
        if case .confirming = self { self = .idle }
    }

    mutating func launch(_ need: Prerequisite, open: (String) -> Bool) {
        guard let command = need.installer, open(command) else { self = .idle; return }
        self = .awaitingRecheck(need.id)
    }
}
