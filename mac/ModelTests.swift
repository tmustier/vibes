import Foundation

@MainActor func testModelStore() async throws {
    let model = ModelSettings.Model(provider: "one", id: "alpha", providers: ["one"])
    let name = model.name
    let row = ModelSettings.Row(pattern: name, model: model)
    let initial = ModelSettings(current: name, thinking: "low", rows: [row], levels: ["low", "medium", "high"])
    let failure = Installation.Failure(message: "Could not save.")

    typealias Reply = CheckedContinuation<ModelSettings, Error>
    let (calls, sender) = AsyncStream<(ModelEdit?, Reply)>.makeStream()
    var iterator = calls.makeAsyncIterator()
    func expect(_ change: ModelEdit?) async -> Reply {
        let (actual, reply) = await iterator.next()!
        assert(actual == change)
        return reply
    }
    var writing = false
    var catalogCalls = 0
    let store = ModelStore(request: { change in
        if change != nil {
            assert(!writing, "Only one writer may call Pi at a time")
            writing = true
        }
        defer { if change != nil { writing = false } }
        return try await withCheckedThrowingContinuation { sender.yield((change, $0)) }
    }, fetchCatalog: {
        catalogCalls += 1
        if catalogCalls == 1 { throw failure }
        return [name]
    })

    func refresh(with settings: ModelSettings) async {
        let task = Task { await store.refresh() }
        await expect(nil).resume(returning: settings)
        await task.value
    }
    let stale = Task { await store.refresh() }
    let old = await expect(nil)
    await refresh(with: initial)
    old.resume(throwing: failure)
    await stale.value
    assert(store.settings == initial && store.error == nil)

    let cancelled = Task { await store.refresh() }
    let cancelledCall = await expect(nil)
    cancelled.cancel()
    cancelledCall.resume(throwing: failure)
    await cancelled.value
    assert(store.settings == initial && store.error == nil)

    let overlappingRead = Task { await store.refresh() }
    let staleData = await expect(nil)
    func pressRight() {
        store.adjustThinking(at: 0, backwards: false, codexEnabled: true) { assertionFailure() }
    }
    pressRight()
    let medium = await expect(.modelThinking("medium", for: name))
    pressRight()
    pressRight()
    let fallback = store.save(.thinking("medium"))
    assert(store.saving && store.settings == initial)
    assert(store.displayed?.rows.first?.model?.level == "high" && store.displayed?.thinking == "medium")
    var edited = initial
    edited.rows[0].model?.level = "medium"
    medium.resume(returning: edited)
    let high = await expect(.modelThinking("high", for: name))
    assert(store.saving && store.settings == edited && store.displayed?.rows.first?.model?.level == "high")
    edited.rows[0].model?.level = "high"
    high.resume(returning: edited)
    edited.thinking = "medium"
    await expect(.thinking("medium")).resume(returning: edited)
    try await fallback.value
    staleData.resume(returning: initial)
    await overlappingRead.value
    assert(!store.saving && store.settings == edited && store.displayed == edited)

    store.save(.modelThinking("", for: name))
    assert(store.displayed?.rows.first?.model?.level == nil)
    let later = store.save(.thinking("low"))
    await expect(.modelThinking("", for: name)).resume(throwing: failure)
    edited.thinking = "low"
    await expect(.thinking("low")).resume(returning: edited)
    try await later.value
    assert(!store.saving && store.displayed == edited && store.error?.hasSuffix(failure.message) == true)

    let draft = ModelScopeDraft(edited)
    draft.patterns.append("two/beta")
    var external = edited
    external.rows = []
    await refresh(with: external)
    assert(store.settings == external && store.error == nil)
    let conflict = Installation.Failure(message: "The model list changed in Pi. Refresh and try again.")
    let save = Task { await draft.save(in: store) }
    let scope = await expect(.scope([name, "two/beta"], original: edited.patterns))
    assert(draft.saving && store.saving)
    scope.resume(throwing: conflict)
    let saved = await save.value
    assert(!saved && !draft.saving && draft.state == .failed(conflict.message) && store.settings == external)
    assert(draft.patterns == [name, "two/beta"])
    draft.patterns.removeAll()
    let retry = Task { await draft.save(in: store) }
    await expect(.scope([], original: edited.patterns)).resume(throwing: conflict)
    let retried = await retry.value
    assert(!retried && !draft.saving && draft.patterns.isEmpty && draft.state == .failed(conflict.message))

    await refresh(with: external)
    let reopened = ModelScopeDraft(store.settings!)
    reopened.patterns = [name]
    let commit = Task { await reopened.save(in: store) }
    await expect(.scope([name], original: external.patterns)).resume(returning: edited)
    let committed = await commit.value
    assert(committed && !reopened.saving && store.settings == edited && store.error == nil)

    await store.loadCatalog()
    assert(store.catalog.error == failure.message && store.error == nil && store.catalog.value == nil)
    await store.loadCatalog()
    await store.loadCatalog()
    assert(store.catalog.error == nil && store.catalog.value == [name] && catalogCalls == 2)
}
