import Foundation

struct Update: Decodable {
    struct Step: Decodable {
        let name: String
        let ok: Bool
        let detail: String?
    }
    let finishedAt: String
    let ok: Bool
    let steps: [Step]?
    var date: String {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return (format.date(from: finishedAt) ?? ISO8601DateFormatter().date(from: finishedAt))?
            .formatted(date: .abbreviated, time: .shortened) ?? finishedAt
    }
}

enum InstallationState: Equatable {
    case missing, running(String), stopped(String), connect, installed

    init(script: URL, marker: URL) {
        let installed = FileManager.default.isExecutableFile(atPath: script.path)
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
    var root: URL { directory.appending(path: "git/github.com/tmustier/vibes") }
    var script: URL { root.appending(path: "scripts/vibes") }
    private var marker: URL { directory.appending(path: "vibes-bootstrap") }
    var state: InstallationState { InstallationState(script: script, marker: marker) }

    func skipConnection() throws {
        guard state == .connect else { return }
        try FileManager.default.removeItem(at: marker)
    }
    var update: Update? {
        guard let data = try? Data(contentsOf: directory.appending(path: "vibes-update.json")) else { return nil }
        return try? JSONDecoder().decode(Update.self, from: data)
    }

    // The full nightly log includes other workspaces. Only show the result of this run.
    func runUpdate() async -> String {
        let previous = update?.finishedAt
        do {
            _ = try await run(["VIBES_APP_PATH=" + Bundle.main.bundleURL.path, script.path, "update"])
        } catch {
            let output = error.localizedDescription
            if output.contains("vibes update is already running.") { return "vibes update is already running." }
            if output.contains("offline; vibes refresh retries hourly") { return "Offline. Vibes will retry when you reconnect." }
            if let line = output.split(separator: "\n").first(where: { $0.hasPrefix("Error: Cannot stage a shared Git checkout:") }) {
                return String(line.dropFirst("Error: ".count))
            }
        }
        guard let latest = update, latest.finishedAt != previous, let steps = latest.steps else {
            return "No new result recorded. Check the update log."
        }
        if !latest.ok {
            let failed = steps.filter { !$0.ok }.map(\.name).joined(separator: ", ")
            return "Failed: \(failed). Check the update log."
        }
        var message = steps.first { $0.name == "mac-app" }?.detail ?? "Vibes updated."
        if steps.contains(where: { !$0.ok }) { message += " Telemetry upload pending. Vibes retries hourly." }
        return message
    }

    // Finder does not load the user's shell configuration. Prefer the shared nvm major.
    var environment: [String: String] {
        var env = ProcessInfo.processInfo.environment
        // Trust the certificates this Mac trusts, such as a company network's, as scripts/vibes does.
        env["NODE_USE_SYSTEM_CA"] = env["NODE_USE_SYSTEM_CA"] ?? "1"
        let home = FileManager.default.homeDirectoryForCurrentUser.path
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
            process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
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
        return try await bridge("features", [directory.path] + change)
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
