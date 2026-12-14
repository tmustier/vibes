import Foundation
import Observation

struct Feature: Decodable, Identifiable, Equatable {
    enum Choice: String, Decodable { case `default`, on, off }

    let id: String
    var choice: Choice
    let defaultEnabled, bundleEnabled, replacedByHarness: Bool

    var personal: Bool { choice != .default }
    var enabled: Bool { personal ? choice == .on : defaultEnabled }
    var replaced: Bool { !personal && replacedByHarness }

    func choice(for value: Bool) -> Choice {
        value == defaultEnabled ? .default : (value ? .on : .off)
    }
}

@MainActor @Observable final class FeatureStore {
    enum State: Equatable {
        case idle, reading, saving, saved, failed(String)
    }

    enum QuitChoice { case retry, discard, cancel }

    private(set) var state: State = .idle
    private(set) var rows: [Feature] = []
    private var pending: [(id: String, choice: Feature.Choice)] = []
    private var worker: Task<Void, Never>?
    private let installation: Installation
    private let invalidate: () -> Void

    init(_ installation: Installation, invalidate: @escaping () -> Void) {
        self.installation = installation
        self.invalidate = invalidate
    }

    var hasUnsavedChanges: Bool { !pending.isEmpty }

    func confirmQuit(ask: () -> QuitChoice) async -> Bool {
        while hasUnsavedChanges {
            if let worker {
                await worker.value
                continue
            }
            switch ask() {
            case .retry: await refresh(retry: true)
            case .discard: return true
            case .cancel: return false
            }
        }
        return true
    }

    var problem: String? {
        if case .failed(let message) = state { return message }
        return nil
    }

    var status: String {
        switch state {
        case .saving: "Saving…"
        case .saved: "Saved. Run /reload in Pi."
        case .failed: pending.isEmpty ? "Couldn’t load settings." : "Changes not saved. Retry to save them."
        default: "Switches save automatically."
        }
    }

    func reset() {
        worker?.cancel()
        worker = nil
        pending = []
        rows = []
        state = .idle
    }

    func set(_ id: String, _ choice: Feature.Choice) {
        guard let index = rows.firstIndex(where: { $0.id == id }), rows[index].choice != choice else { return }
        rows[index].choice = choice
        pending.append((id, choice))
        invalidate()
        if problem == nil { start() }
    }

    func refresh(retry: Bool = false) async {
        if !retry, problem != nil, hasUnsavedChanges { return }
        await start().value
    }

    @discardableResult private func start() -> Task<Void, Never> {
        state = pending.isEmpty ? .reading : .saving
        if let worker { return worker }
        let task = Task {
            defer { if !Task.isCancelled { worker = nil } }
            do {
                repeat {
                    let edit = pending.first
                    var latest = try await installation.features(edit)
                    guard !Task.isCancelled else { return }
                    if edit != nil { pending.removeFirst() }
                    for (id, choice) in pending {
                        if let i = latest.firstIndex(where: { $0.id == id }) { latest[i].choice = choice }
                    }
                    let changed = edit != nil || (!rows.isEmpty && rows != latest)
                    if changed { invalidate() }
                    if rows != latest { rows = latest }
                    if pending.isEmpty { state = changed ? .saved : .idle }
                } while !pending.isEmpty
            } catch {
                if !Task.isCancelled { state = .failed(error.localizedDescription) }
            }
        }
        worker = task
        return task
    }
}
