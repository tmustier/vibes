import SwiftUI

private typealias RoleObject = [String: Any]

private func object(_ value: Any?) throws -> RoleObject {
    guard let value else { return [:] }
    guard let fields = value as? RoleObject else {
        throw Installation.Failure(message: "Expected an object in the agent settings. Check settings.json.")
    }
    return fields
}

private func readObject(_ file: URL) throws -> RoleObject {
    guard FileManager.default.fileExists(atPath: file.path) else { return [:] }
    return try object(JSONSerialization.jsonObject(with: Data(contentsOf: file)))
}

struct AgentRole: Identifiable, Equatable {
    struct Edit: Equatable {
        var model: String?
        var instructions: String?

        fileprivate init(_ fields: RoleObject) throws {
            model = fields["model"] as? String
            if fields["model"] as? Bool == false { model = "inherit" }
            instructions = fields["systemPrompt"] as? String
            if (fields["model"] != nil && model == nil) || (fields["systemPrompt"] != nil && instructions == nil) {
                throw Installation.Failure(message: "Check the agent model and systemPrompt in settings.json.")
            }
        }
    }

    struct Route: Identifiable, Equatable {
        let id: String
        let label: String
        let details: String
        let edit: Edit
        let standard: Edit?
    }

    let id: String
    let title: String
    let purpose: String
    let routes: [Route]
    let fallbackModel: String
    let fallbackInstructions: String
    var summary: String {
        let current = edits
        let models = Set(routes.indices.map { model($0, in: current) })
        return models.count == 1 ? model(0, in: current) : "By provider"
    }
    var edits: [Edit] { routes.map(\.edit) }
    var defaults: [Edit]? { routes.first?.standard == nil ? nil : routes.compactMap(\.standard) }

    // The first entry is the general override. A provider only replaces the fields it declares.
    func model(_ index: Int, in edits: [Edit]) -> String {
        let model = edits[index].model ?? edits[0].model ?? fallbackModel
        return model == "inherit" ? "Parent model" : model
    }

    func instructions(_ index: Int, in edits: [Edit]) -> String {
        edits[index].instructions ?? edits[0].instructions ?? fallbackInstructions
    }
}

struct AgentRoleSettings {
    private let directory: URL
    private let settings: RoleObject
    let roles: [AgentRole]
    let choices: [String]

    init(directory: URL) throws {
        try self.init(directory: directory, current: readObject(directory.appending(path: "settings.json")))
    }

    private init(directory: URL, current: RoleObject) throws {
        self.directory = directory
        let installation = Installation(directory: directory)
        let root = installation.root
        settings = current
        let enabled = current["enabledModels"] as? [String] ?? []
        var seen = Set<String>()
        choices = enabled.compactMap { pattern in
            guard pattern.contains("/"), !pattern.contains("*") else { return nil }
            let name = pattern.replacingOccurrences(of: ":(off|minimal|low|medium|high|xhigh|max)$", with: "", options: .regularExpression)
            return seen.insert(name).inserted ? name : nil
        }
        let template = try readObject(root.appending(path: "settings.template.json"))
        let config = try readObject(directory.appending(path: "extensions/subagent/config.json"))
        let personal = try object(current["subagents"])
        let standard = try object(template["subagents"])
        let features = try readObject(directory.appending(path: "vibes.json"))
        // Match sync-settings.mjs: OpenAI provider keys move too; Claude keeps both parent keys.
        let excluded = (current["packages"] as? [Any] ?? []).contains { item in
            guard let pkg = item as? RoleObject, let source = pkg["source"] as? String,
                  installation.matchesCheckout(source) else { return false }
            return (pkg["extensions"] as? [String] ?? []).contains { $0.range(of: #"^[!-](\./)?extensions/claude-code\.ts$"#, options: .regularExpression) != nil }
        }
        let claudeEnabled = (features["features"] as? RoleObject)?["claude-code"] as? Bool ?? true
        let claude = claudeEnabled && !excluded ? "claude-code" : "anthropic"
        let provider = current["defaultProvider"] as? String
        let usesOpenAI = provider == "openai" || (provider != "openai-codex" && enabled.contains { $0.hasPrefix("openai/") })
        let openAI = usesOpenAI ? "openai" : "openai-codex"
        func adapted(_ name: String) -> String {
            name.replacingOccurrences(of: #"^openai(-codex)?(?=/|$)"#, with: openAI, options: .regularExpression)
                .replacingOccurrences(of: #"^(anthropic|claude-code)(?=/claude-)"#, with: claude, options: .regularExpression)
        }
        func layers(_ source: RoleObject, for name: String, isTemplate: Bool) throws -> [String: RoleObject] {
            var result = ["": try object(object(source["agentOverrides"])[name])]
            for (key, value) in try object(source["agentOverridesByProvider"]) {
                if let fields = try object(value)[name] { result[isTemplate ? adapted(key) : key] = try object(fields) }
            }
            return result
        }
        let descriptions = [
            ("worker", "Carry out a separate task"), ("oracle", "Get a second opinion"),
            ("scout", "Find relevant code"), ("delegate", "Handle a quick request"),
            ("researcher", "Research a question"), ("evidence-auditor", "Check claims against sources")
        ]
        roles = try descriptions.map { name, purpose in
            let file = root.appending(path: "node_modules/pi-subagents/agents/\(name).md")
            let user = try Self.definition(directory.appending(path: "agents/\(name).md"))
            let definition = try user["name"] == name ? user : Self.definition(file)
            let local = try layers(personal, for: name, isTemplate: false)
            let bundled = try layers(standard, for: name, isTemplate: true)
            let keys = Set(local.keys).union(bundled.keys).sorted()
            let routes = try keys.map { key in
                let override = (local[""] ?? [:]).merging(local[key] ?? [:]) { _, scoped in scoped }
                let details = Self.details(for: override, definition: definition, settings: personal, config: config)
                var defaults = try AgentRole.Edit(bundled[key] ?? [:])
                defaults.model = defaults.model.map(adapted)
                return AgentRole.Route(id: key, label: key.isEmpty ? "General" : key,
                                       details: details, edit: try AgentRole.Edit(local[key] ?? [:]),
                                       standard: standard.isEmpty ? nil : defaults)
            }
            return AgentRole(id: name, title: name.replacingOccurrences(of: "-", with: " ").capitalized,
                             purpose: purpose, routes: routes,
                             fallbackModel: definition["model"] ?? personal["defaultModel"] as? String ?? "inherit",
                             fallbackInstructions: definition["systemPrompt"] ?? "")
        }
    }

    private static func details(for override: RoleObject, definition: [String: String], settings: RoleObject, config: RoleObject) -> String {
        let context = config["defaultSubagentContext"] as? String ?? override["defaultContext"] as? String
            ?? (override["defaultContext"] == nil ? definition["defaultContext"] : nil)
        let tools = override["tools"] as? [String]
        let list = tools?.joined(separator: ", ") ?? override["tools"] as? String ?? definition["tools"]
        var access = list == "inherit" ? "Parent tools" : "Tools: \(list ?? "default")"
        if tools?.isEmpty == true || override["tools"] as? Bool == false { access = "No tools" }
        if let excluded = override["excludeTools"] as? [String], !excluded.isEmpty {
            access += " except " + excluded.joined(separator: ", ")
        }
        var details = [context == "fork" ? "Fork when available" : "Fresh context", access]
        var thinking = override["thinking"] as? String
        if override["thinking"] == nil && settings["disableThinking"] as? Bool != true {
            thinking = definition["thinking"] ?? settings["defaultThinking"] as? String
        }
        if let thinking { details.append("\(thinking.capitalized) thinking") }
        if override["disabled"] as? Bool == true || (override.isEmpty && settings["disableBuiltins"] as? Bool == true) {
            details.insert("Disabled", at: 0)
        }
        return details.joined(separator: "  ·  ")
    }

    // The six bundled role files use single-line frontmatter followed by the actual prompt.
    private static func definition(_ file: URL) throws -> [String: String] {
        guard FileManager.default.fileExists(atPath: file.path) else { return [:] }
        let text = try String(contentsOf: file, encoding: .utf8).replacingOccurrences(of: "\r\n", with: "\n")
        guard text.hasPrefix("---\n"), let end = text.range(of: "\n---\n") else { return [:] }
        var result = ["systemPrompt": text[end.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)]
        for line in text[..<end.lowerBound].split(separator: "\n") {
            let parts = line.split(separator: ":", maxSplits: 1)
            if parts.count == 2 { result[String(parts[0])] = parts[1].trimmingCharacters(in: .whitespaces) }
        }
        return result
    }

    @discardableResult func save(_ role: AgentRole, edits: [AgentRole.Edit]) throws -> AgentRole {
        let file = directory.appending(path: "settings.json")
        // Pi's FileSettingsStorage uses proper-lockfile with realpath: false.
        let lock = file.appendingPathExtension("lock")
        do { try FileManager.default.createDirectory(at: lock, withIntermediateDirectories: false) }
        catch { throw Installation.Failure(message: "Couldn’t lock settings.json. Try saving again.") }
        defer { try? FileManager.default.removeItem(at: lock) }
        let latest = try AgentRoleSettings(directory: directory)
        guard edits.count == role.routes.count, let index = latest.roles.firstIndex(of: role) else {
            throw Installation.Failure(message: "This role changed on disk. Copy your edits, then go back to Delegation and reopen the role.")
        }
        var root = latest.settings
        var agents = try object(root["subagents"])
        var providers = try object(agents["agentOverridesByProvider"])
        for (route, edit) in zip(role.routes, edits) where edit != route.edit {
            if edit.model != route.edit.model, let model = edit.model, model.contains(where: \.isWhitespace) {
                throw Installation.Failure(message: "Enter a model name without spaces for \(route.label), such as provider/model.")
            }
            let key = route.id
            var scope = try object(key.isEmpty ? agents["agentOverrides"] : providers[key])
            var fields = try object(scope[role.id])
            if edit.model != route.edit.model { fields["model"] = edit.model }
            if edit.instructions != route.edit.instructions { fields["systemPrompt"] = edit.instructions }
            scope[role.id] = fields.isEmpty ? nil : fields
            if key.isEmpty {
                agents["agentOverrides"] = scope.isEmpty ? nil : scope
            } else {
                providers[key] = scope.isEmpty ? nil : scope
                agents["agentOverridesByProvider"] = providers.isEmpty ? nil : providers
            }
        }
        root["subagents"] = agents
        // Removing the last override for a provider can remove its route. Rebuild the
        // editor baseline from the exact settings we write, not a later disk read.
        let updated = try AgentRoleSettings(directory: directory, current: root)
        var data = try JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        data.append(10)
        try data.write(to: file.resolvingSymlinksInPath(), options: .atomic)
        return updated.roles[index]
    }
}

@MainActor @Observable final class AgentRoleDraft {
    let settings: AgentRoleSettings
    private let drafts: DraftGuard
    private let startup: StartupCheck
    private(set) var role: AgentRole
    private(set) var problem: String?
    private(set) var saved = false
    var selected = 0
    var changed: Bool { edits != role.edits }
    var edits: [AgentRole.Edit] {
        didSet {
            problem = nil
            saved = false
            if changed {
                drafts.register("the \(role.title) role", save: { [weak self] in self?.save() ?? false },
                                discard: { [weak self] in self?.discard() })
            } else {
                drafts.clear()
            }
        }
    }

    init(settings: AgentRoleSettings, role: AgentRole, setup: Setup) {
        self.settings = settings
        self.role = role
        drafts = setup.drafts
        startup = setup.startup
        edits = role.edits
    }

    func source(_ field: KeyPath<AgentRole.Edit, String?>) -> String {
        guard let value = edits[selected][keyPath: field] else {
            return selected == 0 ? "Role default" : "Inherited from General"
        }
        return role.routes[selected].standard?[keyPath: field] == value ? "Vibes default" : "Custom"
    }

    // A text control can outlive the route it was editing when a save removes a provider.
    func field(_ key: WritableKeyPath<AgentRole.Edit, String?>) -> Binding<String> {
        let provider = role.routes[selected].id
        func index() -> Int? { role.routes.firstIndex { $0.id == provider } }
        return Binding(get: {
            guard let i = index() else { return "" }
            if key == \.instructions { return self.role.instructions(i, in: self.edits) }
            return self.edits[i].model ?? ""
        }, set: { value in
            guard let i = index() else { return }
            self.edits[i][keyPath: key] = key == \.model && value.isEmpty ? nil : value
        })
    }

    private func discard() {
        edits = role.edits
    }

    @discardableResult func save() -> Bool {
        do {
            let provider = role.routes[selected].id
            role = try settings.save(role, edits: edits)
            selected = role.routes.firstIndex { $0.id == provider } ?? 0
            edits = role.edits
            saved = true
            startup.invalidate()
            return true
        } catch {
            problem = error.localizedDescription
            return false
        }
    }
}

struct AgentRoles: View {
    let directory: URL
    @Binding var editing: String?
    @Environment(Setup.self) private var setup
    @Environment(\.scenePhase) private var phase
    @State private var roles: [AgentRole] = []
    @State private var draft: AgentRoleDraft?
    @State private var problem: String?

    private func refresh() {
        do {
            let settings = try AgentRoleSettings(directory: directory)
            roles = settings.roles
            draft = roles.first { $0.id == editing }.map { AgentRoleDraft(settings: settings, role: $0, setup: setup) }
            problem = nil
        } catch {
            roles = []
            draft = nil
            problem = error.localizedDescription
        }
    }

    var body: some View {
        Group {
            if editing != nil {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 12) {
                        Button {
                            if setup.drafts.mayLeave() { editing = nil }
                        } label: {
                            Label("Delegation", systemImage: "chevron.left")
                        }.buttonStyle(KeyButton()).keyboardShortcut(.cancelAction)
                        if let draft {
                            Text(draft.role.title).font(.title2.weight(.semibold)).foregroundStyle(Color.heading)
                                .accessibilityAddTraits(.isHeader)
                            Text(draft.role.purpose).foregroundStyle(Color.muted)
                        }
                    }
                    if let draft { AgentRoleEditor(draft: draft) } else { loadError }
                }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            } else {
                overview
            }
        }
        .onChange(of: editing, initial: true) { if draft?.changed != true { refresh() } }
        .onChange(of: phase) { if phase == .active && editing == nil { refresh() } }
    }

    @ViewBuilder private var loadError: some View {
        if let problem {
            HStack {
                Text(problem).foregroundStyle(Color.bodyText)
                Spacer()
                Button("Retry", action: refresh).buttonStyle(KeyButton()).buttonStyle(ActionButton())
            }.padding(14)
        }
    }

    private var overview: some View {
        VStack(spacing: 0) {
            loadError
            ForEach(roles) { role in
                if role.id != roles.first?.id { Rule() }
                Button { editing = role.id } label: {
                    HStack(spacing: 12) {
                        Text(role.title).fontWeight(.medium).foregroundStyle(Color.heading).frame(width: 115, alignment: .leading)
                        Text(role.purpose).frame(maxWidth: .infinity, alignment: .leading)
                        Text(role.summary).foregroundStyle(Color.muted).lineLimit(1).truncationMode(.middle)
                            .frame(width: 160, alignment: .trailing).help(role.summary)
                        Image(systemName: "chevron.right").foregroundStyle(Color.muted)
                    }.padding(4).frame(minHeight: 38).contentShape(Rectangle())
                }.buttonStyle(KeyButton()).buttonStyle(NavigationStyle()).accessibilityHint("Edit \(role.title)")
            }
        }.panel()
    }
}

private struct AgentRoleEditor: View {
    @Bindable var draft: AgentRoleDraft
    private var role: AgentRole { draft.role }
    private var index: Int { draft.selected }
    private var reset: String { index == 0 ? "Use role default" : "Use General" }

    private var modelField: some View {
        let model = draft.field(\.model)
        return HStack(spacing: 10) {
            Text("Model").sectionTitle()
            TextField(role.model(index, in: draft.edits), text: model).textFieldStyle(.roundedBorder)
                .autocorrectionDisabled().accessibilityLabel("Role model")
                .help("Enter provider/model or choose a model. “inherit” uses the parent model.")
            Menu("Choose") {
                Button(reset) { model.wrappedValue = "" }
                Button("Parent model") { model.wrappedValue = "inherit" }
                Divider()
                ForEach(draft.settings.choices, id: \.self) { name in Button(name) { model.wrappedValue = name } }
            }.fixedSize()
            Text(draft.source(\.model)).font(.callout).foregroundStyle(Color.muted)
        }
    }

    private var instructions: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Role instructions").sectionTitle()
                Text(draft.source(\.instructions)).font(.callout).foregroundStyle(Color.muted)
                Spacer()
                Button(reset) { draft.edits[index].instructions = nil }.buttonStyle(KeyButton())
                    .disabled(draft.edits[index].instructions == nil)
            }
            TextEditor(text: draft.field(\.instructions)).font(.body).scrollContentBackground(.hidden)
                .padding(10).frame(maxWidth: .infinity, maxHeight: .infinity).panel()
                .accessibilityLabel("Role instructions")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Personal settings on this Mac. Project and run settings can override these choices.")
                .font(.callout).foregroundStyle(Color.muted)
            VStack(alignment: .leading, spacing: 10) {
                if role.routes.count > 1 {
                    HStack {
                        Picker("Parent provider", selection: $draft.selected) {
                            ForEach(Array(role.routes.enumerated()), id: \.element.id) { i, route in Text(route.label).tag(i) }
                        }.frame(maxWidth: 290)
                        Text("Providers inherit General unless you customize a field.")
                            .font(.callout).foregroundStyle(Color.muted)
                    }
                }
                modelField.id(role.routes[index].id)
                HStack {
                    if draft.edits[index].model == "inherit" { Text("Uses the parent model.") }
                    Text(role.routes[index].details).textSelection(.enabled)
                }.font(.callout).foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true)
            }.padding(12).panel()
            instructions.id(role.routes[index].id)
            if let problem = draft.problem {
                Text(problem).foregroundStyle(Color.heading).textSelection(.enabled).lineLimit(3).help(problem)
            }
            HStack {
                if let defaults = role.defaults {
                    Button("Restore Vibes defaults") { draft.edits = defaults }.buttonStyle(KeyButton())
                        .disabled(draft.edits == defaults).help("Restore the Vibes model and instructions for all parent providers.")
                }
                Spacer()
                if draft.saved { Text("Saved. Run /reload in Pi.").foregroundStyle(Color.ready) }
                if draft.changed { Text("Unsaved changes").foregroundStyle(Color.muted) }
                Button("Save") { draft.save() }.buttonStyle(KeyButton()).buttonStyle(ActionButton(primary: true))
                    .keyboardShortcut("s").disabled(!draft.changed)
            }
        }.foregroundStyle(Color.bodyText)
    }
}
