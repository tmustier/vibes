import Foundation
import Observation

struct ModelSettings: Decodable, Equatable {
    struct Model: Decodable, Equatable {
        let provider, id: String
        let providers: [String]
        var level: String?
        var personal: Bool?
        var name: String { provider + "/" + id }
    }

    struct Row: Decodable, Equatable {
        let pattern: String
        var model: Model?
        var title: String { model?.id ?? pattern }
        var name: String? { model?.name }

        var isCodexAstra: Bool { name == "openai-codex/gpt-6.3-astra" }

        func stops(_ levels: [String], codexEnabled: Bool) -> [String] {
            isCodexAstra && codexEnabled ? levels + ["persistent"] : levels
        }
    }

    let current: String
    var thinking: String
    var rows: [Row]
    let levels: [String]
    var patterns: [String] { rows.map(\.pattern) }
    var choices: [String] { rows.compactMap(\.name) }

    var savedIndicesInCycleOrder: [Int] {
        let first = rows.firstIndex { $0.name == current } ?? 0
        return Array(first..<rows.count) + Array(0..<first)
    }
    var cyclePatterns: [String] { savedIndicesInCycleOrder.map { rows[$0].pattern } }
}

extension Installation {
    func modelSettings(_ change: ModelEdit? = nil) async throws -> ModelSettings {
        let arguments: [String]
        switch change {
        case nil: arguments = []
        case .model(let name): arguments = ["model", name]
        case .provider(let provider, let name): arguments = ["provider", provider, name]
        case .thinking(let level): arguments = ["thinking", level]
        case .modelThinking(let level, let name): arguments = ["modelThinking", level, name]
        case .scope(let patterns, let original):
            let lists = try [patterns, original].map { String(decoding: try JSONEncoder().encode($0), as: UTF8.self) }
            arguments = ["scope"] + lists
        }
        return try await bridge("models", [root.path, directory.path] + arguments)
    }
}

enum ModelEdit: Equatable {
    case model(String), provider(String, for: String)
    case thinking(String), modelThinking(String, for: String)
    case scope([String], original: [String])
}

@MainActor @Observable final class ModelStore {
    private let request: @MainActor (ModelEdit?) async throws -> ModelSettings
    private let fetchCatalog: @MainActor () async throws -> [String]
    private var snapshot: Snapshot<ModelSettings> = .empty
    private(set) var catalog: Snapshot<[String]> = .empty
    var settings: ModelSettings? { snapshot.value }
    var error: String? { snapshot.error }

    @ObservationIgnored private var readID = 0
    @ObservationIgnored private var lastWrite: Task<Void, Error>?
    private var pending: [ModelEdit] = []
    var saving: Bool { !pending.isEmpty }
    var canAdjustThinking: Bool {
        pending.allSatisfy {
            switch $0 {
            case .thinking, .modelThinking: true
            default: false
            }
        }
    }

    convenience init(installation: Installation) {
        self.init(request: installation.modelSettings) {
            try await installation.bridge("models", [installation.root.path, installation.directory.path, "catalog"])
        }
    }

    init(request: @escaping @MainActor (ModelEdit?) async throws -> ModelSettings,
         fetchCatalog: @escaping @MainActor () async throws -> [String]) {
        self.request = request
        self.fetchCatalog = fetchCatalog
    }

    func loadCatalog() async {
        switch catalog {
        case .ready, .loading: return
        case .empty, .failed: catalog = .loading(nil)
        }
        do { catalog = .ready(try await fetchCatalog()) }
        catch { catalog = .failed(nil, error.localizedDescription) }
    }

    func refresh() async {
        readID += 1
        let id = readID
        if let lastWrite {
            _ = await lastWrite.result
            guard id == readID, error == nil, !Task.isCancelled else { return }
        }
        snapshot = .loading(settings)
        let result: Snapshot<ModelSettings>
        do { result = .ready(try await request(nil)) }
        catch { result = .failed(settings, error.localizedDescription) }
        guard id == readID else { return }
        snapshot = Task.isCancelled ? settings.map(Snapshot.ready) ?? .empty : result
    }

    @discardableResult
    func save(_ change: ModelEdit) -> Task<Void, Error> {
        readID += 1
        if !saving { snapshot = settings.map(Snapshot.ready) ?? .empty }
        pending.append(change)
        let previous = lastWrite
        let write = Task {
            _ = await previous?.result
            defer {
                pending.removeFirst()
                if pending.isEmpty { lastWrite = nil }
            }
            do {
                let latest = try await request(change)
                if case .failed(_, let message) = snapshot { snapshot = .failed(latest, message) }
                else { snapshot = .ready(latest) }
            } catch {
                snapshot = .failed(settings, error.localizedDescription)
                throw error
            }
        }
        lastWrite = write
        return write
    }

    var displayed: ModelSettings? {
        guard var data = settings else { return nil }
        for change in pending {
            switch change {
            case .thinking(let level): data.thinking = level
            case .modelThinking(let level, let name):
                if let index = data.rows.firstIndex(where: { $0.name == name }) {
                    data.rows[index].model?.level = level.isEmpty ? nil : level
                }
            default: break
            }
        }
        return data
    }

    func adjustThinking(at index: Int, backwards: Bool, codexEnabled: Bool, persistent: () -> Void) {
        guard canAdjustThinking, let data = displayed, data.rows.indices.contains(index) else { return }
        let row = data.rows[index]
        let level = row.model?.level ?? data.thinking
        let stops = row.stops(data.levels, codexEnabled: codexEnabled)
        guard let name = row.name, let next = stops.moving(from: level, backwards: backwards), next != level else { return }
        if next == "persistent" { persistent() }
        else { save(.modelThinking(next, for: name)) }
    }
}

@MainActor @Observable final class ModelScopeDraft: Identifiable {
    let original: ModelSettings
    var patterns: [String]
    var selected: Int?
    enum State: Equatable { case editing, saving, failed(String) }
    private(set) var state: State = .editing
    var saving: Bool { state == .saving }

    init(_ settings: ModelSettings, selected savedIndex: Int? = nil) {
        original = settings
        patterns = settings.cyclePatterns
        selected = savedIndex.flatMap { settings.savedIndicesInCycleOrder.firstIndex(of: $0) }
    }

    private func isDefault(_ pattern: String) -> Bool {
        pattern == original.current || original.levels.contains { pattern == original.current + ":" + $0 }
    }

    var hasPinnedDefault: Bool { patterns.first.map(isDefault) ?? false }

    var changed: Bool { patterns != original.cyclePatterns }

    func add(_ pattern: String) {
        let index = isDefault(pattern) ? 0 : patterns.endIndex
        patterns.insert(pattern, at: index)
        selected = index
    }

    func canMove(_ offset: Int) -> Bool {
        guard let selected, patterns.indices.contains(selected + offset) else { return false }
        return !hasPinnedDefault || (selected > 0 && selected + offset > 0)
    }

    func move(_ offset: Int) {
        guard let selected, canMove(offset) else { return }
        patterns.swapAt(selected, selected + offset)
        self.selected = selected + offset
    }

    func save(in store: ModelStore) async -> Bool {
        guard !saving else { return false }
        state = .saving
        do {
            try await store.save(.scope(patterns, original: original.patterns)).value
            state = .editing
            return true
        } catch {
            state = .failed(error.localizedDescription)
            return false
        }
    }
}
