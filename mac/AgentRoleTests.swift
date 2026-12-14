import Foundation

@MainActor func testAgentRoles() throws {
    let fm = FileManager.default
    let home = fm.temporaryDirectory.appending(path: UUID().uuidString)
    let directory = home.appending(path: ".pi/agent", directoryHint: .isDirectory)
    try fm.createDirectory(at: directory, withIntermediateDirectories: true)
    let root = Installation(directory: directory).root
    let agents = root.appending(path: "node_modules/pi-subagents/agents")
    try fm.createDirectory(at: agents, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: home) }
    let file = directory.appending(path: "settings.json")
    func load() throws -> AgentRoleSettings { try AgentRoleSettings(directory: directory) }
    func read() throws -> NSDictionary {
        guard let settings = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? NSDictionary else {
            fatalError("Expected settings.json to contain an object")
        }
        return settings
    }
    func write(_ text: String, to url: URL) throws { try Data(text.utf8).write(to: url) }
    try write("""
    ---
    name: worker
    defaultContext: fresh
    tools: read, write
    thinking: high
    ---

    Do the work.
    ---
    Check it.
    """, to: agents.appending(path: "worker.md"))
    try write("""
    {"subagents":{
      "agentOverrides":{"worker":{"model":"inherit","tools":"inherit"},"oracle":{"systemPrompt":"Advise."}},
      "agentOverridesByProvider":{
        "openai-codex":{"oracle":{"model":"claude-code/claude-test"}},
        "anthropic":{"oracle":{"model":"openai-codex/test"}}
      }
    }}
    """, to: root.appending(path: "settings.template.json"))
    try write(#"{"packages":[{"source":"../../projects/vibes","extensions":["!./extensions/claude-code.ts"]}]}"#, to: file)
    let excluded = try load().roles[1]
    assert(excluded.defaults?.last?.model == "anthropic/claude-test")
    try write(#"{"features":{"claude-code":false}}"#, to: directory.appending(path: "vibes.json"))
    let original = """
    {"defaultProvider":"openai","enabledModels":["one/alpha:medium","two/*"],"theme":"light",
     "subagents":{"defaultModel":"one/alpha","agentOverrides":{
        "worker":{"model":"inherit","tools":"inherit"},
        "oracle":{"systemPrompt":"Personal","tools":["read"],"defaultContext":"fork"},
        "scout":{"model":false},"other":{"fast":true}},
        "agentOverridesByProvider":{
            "openai":{"oracle":{"model":"custom/other","thinking":"low"},"other":{"fast":true}},
            "extra":{"oracle":{"systemPrompt":"Special"}}
        }
    }}
    """
    try write(original, to: file)
    let initial = try load()
    assert(initial.roles.map(\.id) == ["worker", "oracle", "scout", "delegate", "researcher", "evidence-auditor"])
    assert(initial.choices == ["one/alpha"])
    let worker = initial.roles[0], oracle = initial.roles[1], scout = initial.roles[2]
    assert(worker.summary == "Parent model" && oracle.summary == "By provider" && scout.summary == "Parent model")
    assert(worker.instructions(0, in: worker.edits) == "Do the work.\n---\nCheck it.")
    assert(worker.routes[0].details == "Fresh context  ·  Parent tools  ·  High thinking")
    assert(oracle.routes.map(\.id) == ["", "anthropic", "extra", "openai"])
    assert(oracle.model(1, in: oracle.edits) == "one/alpha" && oracle.model(3, in: oracle.edits) == "custom/other")
    assert(oracle.instructions(2, in: oracle.edits) == "Special" && oracle.instructions(3, in: oracle.edits) == "Personal")
    assert(oracle.routes[3].details.contains("Fork when available") && oracle.routes[3].details.contains("Tools: read"))
    assert(oracle.defaults?[1].model == "openai/test" && oracle.defaults?[3].model == "anthropic/claude-test")

    var edits = oracle.edits
    edits[0].instructions = "New\nline"
    edits[3].model = "two/new"
    try write(original.replacingOccurrences(of: "light", with: "dark"), to: file)
    try initial.save(oracle, edits: edits)
    let changed = try read()
    assert(changed["theme"] as? String == "dark")
    guard let scoped = changed.value(forKeyPath: "subagents.agentOverridesByProvider.openai") as? NSDictionary else {
        fatalError("Missing provider settings")
    }
    assert(scoped.value(forKeyPath: "oracle.model") as? String == "two/new")
    assert(scoped.value(forKeyPath: "oracle.thinking") as? String == "low" && scoped.value(forKeyPath: "other.fast") as? Bool == true)
    assert(changed.value(forKeyPath: "subagents.agentOverrides.oracle.systemPrompt") as? String == "New\nline")
    assert(changed.value(forKeyPath: "subagents.agentOverrides.oracle.model") == nil)
    assert(changed.value(forKeyPath: "subagents.agentOverrides.scout.model") as? Bool == false)
    do { try initial.save(oracle, edits: oracle.defaults!); assertionFailure("Must reject stale edits") }
    catch let error as Installation.Failure { assert(error.message.contains("changed")) }
    let afterConflict = try read()
    assert(changed == afterConflict)

    let refreshed = try load()
    let updated = refreshed.roles[1]
    try refreshed.save(updated, edits: updated.defaults!)
    let restored = try read()
    assert(restored.value(forKeyPath: "subagents.agentOverridesByProvider.extra") == nil)
    assert(restored.value(forKeyPath: "subagents.agentOverridesByProvider.openai.oracle.model") as? String == "anthropic/claude-test")
    assert(restored.value(forKeyPath: "subagents.agentOverrides.oracle.systemPrompt") as? String == "Advise.")
    assert(restored.value(forKeyPath: "subagents.agentOverrides.oracle.tools") as? [String] == ["read"])
    let lock = file.appendingPathExtension("lock")
    try fm.createDirectory(at: lock, withIntermediateDirectories: false)
    do { try initial.save(worker, edits: worker.edits); assertionFailure("Must respect Pi's lock") }
    catch let error as Installation.Failure { assert(error.message.contains("lock")) }
    try fm.removeItem(at: lock)

    let userAgents = directory.appending(path: "agents")
    try fm.createDirectory(at: userAgents, withIntermediateDirectories: false)
    try write("---\nname: worker\nmodel: user/model\n---\nCustom instructions.", to: userAgents.appending(path: "worker.md"))
    try write("{}", to: file)
    let personal = try load()
    let custom = personal.roles[0]
    assert(custom.summary == "user/model" && custom.instructions(0, in: custom.edits) == "Custom instructions.")
    var draft = custom.edits
    draft[0].model = "new/model"
    draft[0].instructions = "Revised."
    try personal.save(custom, edits: draft)
    let saved = try load()
    assert(saved.roles[0].summary == "new/model" && saved.roles[0].edits == draft)
    try saved.save(saved.roles[0], edits: saved.roles[0].defaults!)
    let reset = try load().roles[0]
    assert(reset.summary == "Parent model" && reset.instructions(0, in: reset.edits) == "Custom instructions.")

    try write(original, to: file)
    let setup = Setup(directory: directory)
    let editor = AgentRoleDraft(settings: initial, role: oracle, setup: setup)
    assert(editor.source(\.instructions) == "Custom" && editor.source(\.model) == "Role default")
    editor.selected = 3
    let providerModel = editor.field(\.model)
    let providerInstructions = editor.field(\.instructions)
    assert(editor.source(\.instructions) == "Inherited from General" && providerInstructions.wrappedValue == "Personal")
    assert(editor.source(\.model) == "Custom" && providerModel.wrappedValue == "custom/other")
    providerInstructions.wrappedValue = ""
    assert(editor.changed && editor.source(\.instructions) == "Custom")
    editor.edits[3].instructions = nil
    assert(!editor.changed && setup.drafts.mayLeave { _ in .cancel })
    editor.selected = 0
    editor.field(\.instructions).wrappedValue = "Revised general instructions."
    assert(providerInstructions.wrappedValue == "Revised general instructions.")
    assert(!setup.drafts.mayLeave { _ in .cancel } && editor.changed)
    editor.selected = 3
    providerInstructions.wrappedValue = "For OpenAI only."
    providerModel.wrappedValue = "invalid name"
    editor.selected = 0
    assert(!setup.drafts.mayLeave { _ in .save })
    assert(editor.problem?.contains("openai") == true && editor.changed && !editor.saved)
    editor.selected = 3
    providerModel.wrappedValue = ""
    assert(editor.source(\.model) == "Inherited from General" && editor.source(\.instructions) == "Custom")
    assert(editor.save() && editor.saved && !editor.changed && editor.problem == nil)
    assert(setup.drafts.mayLeave { _ in .cancel })
    let firstSave = try load().roles[1]
    assert(firstSave == editor.role && firstSave.edits[3].model == nil)
    assert(firstSave.edits[3].instructions == "For OpenAI only." && firstSave.edits[2].instructions == "Special")

    editor.selected = 2
    let removed = editor.field(\.instructions)
    editor.edits = editor.role.defaults!
    assert(!editor.saved && setup.drafts.mayLeave { _ in .save })
    assert(editor.saved && editor.selected == 0 && editor.source(\.instructions) == "Vibes default")
    assert(editor.role.routes.map(\.id) == ["", "anthropic", "openai"])
    removed.wrappedValue = "Stale text editor"
    assert(!editor.changed && removed.wrappedValue.isEmpty)
    editor.selected = 2
    providerInstructions.wrappedValue = "Next revision."
    assert(editor.save() && editor.selected == 2)
    let nextSave = try load().roles[1]
    assert(nextSave == editor.role && nextSave.edits[2].instructions == "Next revision.")
    try write(original, to: file)
    providerModel.wrappedValue = "one/alpha"
    assert(!editor.save() && editor.problem?.contains("changed") == true && editor.changed)
    assert(setup.drafts.mayLeave { _ in .discard } && !editor.changed && editor.problem == nil)
    let unchanged = try load().roles[1]
    assert(unchanged == oracle)

    try write(#"{"subagents":{"agentOverrides":[]}}"#, to: file)
    do { _ = try load(); assertionFailure("Never overwrite malformed overrides") }
    catch let error as Installation.Failure { assert(error.message.contains("Expected an object")) }
}
