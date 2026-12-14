import Foundation
import Observation

enum Snapshot<Value> {
    case empty, loading(Value?), ready(Value), failed(Value?, String)

    var value: Value? {
        switch self {
        case .empty: nil
        case .loading(let value), .failed(let value, _): value
        case .ready(let value): value
        }
    }
    var error: String? {
        guard case .failed(let previous, let message) = self else { return nil }
        return previous == nil ? message : "Showing previous data. " + message
    }
}

struct PreviewInputs: Equatable {
    let light: Bool
    let models: ModelSettings?
    let library: LibraryData?
    let update: String?
}

@MainActor @Observable final class RefreshCoordinator {
    enum Activity { case active, away }
    enum Scan { case idle, onReturn, scanning }

    private let installation: Installation
    private let readInventory: (Bool) async throws -> LibraryData
    private(set) var revision = 0
    private(set) var toolsRevision = 0
    private var activity = Activity.active
    private(set) var scan = Scan.idle
    private(set) var library: Snapshot<LibraryData> = .empty
    private(set) var preview: Snapshot<TerminalSample> = .empty
    private(set) var tools: LocalTools?
    private var libraryRequest = 0

    init(_ installation: Installation, readInventory: ((Bool) async throws -> LibraryData)? = nil) {
        self.installation = installation
        self.readInventory = readInventory ?? { scan in
            if scan { _ = try await installation.run([Bundle.main.resourceURL!.appending(path: "scan").path, installation.root.path]) }
            return try await installation.library()
        }
    }

    func resign() { activity = .away }

    func activate() -> Bool {
        guard activity == .away else { return false }
        activity = .active
        revision += 1
        recheck()
        guard scan == .onReturn else { return false }
        scan = .idle
        return true
    }

    func askPi(open: () -> Bool) {
        if scan != .scanning && open() { scan = .onReturn }
    }

    func recheck() { toolsRevision += 1 }

    func reset() {
        libraryRequest += 1
        scan = .idle
        library = .empty
        preview = .empty
        tools = nil
    }

    @discardableResult func loadLibrary(scanFirst: Bool = false) async -> PiExtension? {
        guard scan != .scanning else { return nil }
        if scanFirst { scan = .scanning }
        let previous = library.value
        libraryRequest += 1
        let request = libraryRequest
        defer { if scanFirst, request == libraryRequest { scan = .idle } }
        library = .loading(previous)
        do {
            let latest = try await readInventory(scanFirst)
            guard request == libraryRequest else { return nil }
            library = .ready(latest)
            guard scanFirst else { return nil }
            let known = Set(previous?.extensions.map(\.id) ?? [])
            return latest.extensions.first { $0.origin == .added && !known.contains($0.id) }
        } catch {
            guard request == libraryRequest else { return nil }
            library = .failed(previous, error.localizedDescription)
            return nil
        }
    }

    func loadTools() async {
        let install = installation
        let helpers: HelperChecks = (try? await install.bridge("requirements", [install.root.path]))
            ?? HelperChecks(uiHarness: .unavailable, piComputerUse: .unavailable)
        let latest = await Task.detached { LocalTools(install, helpers: helpers) }.value
        if !Task.isCancelled, latest != tools { tools = latest }
    }

    func loadSample(light: Bool) async {
        let args = [installation.root.path] + (light ? ["--light"] : [])
        preview = .loading(preview.value)
        do {
            let sample: TerminalSample = try await installation.bridge("preview", args)
            if !Task.isCancelled { preview = .ready(sample) }
        } catch {
            if !Task.isCancelled { preview = .failed(preview.value, "Couldn’t refresh the terminal preview.") }
        }
    }
}
