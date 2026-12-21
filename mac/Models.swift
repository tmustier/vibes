import SwiftUI

private extension Setup {
    var codexEnabled: Bool { feature("codex-provider")?.enabled == true && !featureStore.hasUnsavedChanges }
    var canEditModels: Bool { !checking && modelStore.error == nil && modelStore.canAdjustThinking }
}

private struct ThinkingSlider: View {
    let title: String
    let levels: [String]
    let selection: String
    var fallback: String?
    let save: (String) -> Void
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focused: Bool
    @GestureState private var drag: Int?
    @State private var hovered = false

    private var last: Int { levels.count - 1 }
    private var index: Int {
        let saved = selection.isEmpty ? fallback ?? "" : selection
        return min(last, drag ?? levels.firstIndex(of: saved) ?? 0)
    }
    private var level: String { levels[index] }
    private var label: String {
        switch level {
        case "xhigh": "Extra high"
        case "persistent": "Persistent ∞"
        default: level.capitalized
        }
    }
    private var tint: Color {
        if level == "persistent" { return .action }
        if level == "max" { return scheme == .dark ? Color(red: 0.75, green: 0.61, blue: 1) : .indigo }
        return scheme == .dark ? Color(red: 0.57, green: 0.79, blue: 1) : .action
    }

    private func commit(_ next: Int) {
        guard levels.indices.contains(next), levels[next] != selection else { return }
        save(levels[next])
    }

    private var stars: some View {
        Canvas { context, size in
            for i in 0..<22 {
                let x = 8 + (size.width - 16) * CGFloat(i) / 22
                let y = 3 + (size.height - 6) * CGFloat((i * i + 5 * i + 7) % 23) / 22
                let r: CGFloat = i.isMultiple(of: 4) ? 1.1 : 0.65
                let dot = CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r)
                context.fill(Path(ellipseIn: dot), with: .color(.white.opacity(i.isMultiple(of: 3) ? 0.9 : 0.5)))
            }
        }
    }

    private var track: some View {
        GeometryReader { proxy in
            let radius: CGFloat = 10
            let step = (proxy.size.width - 2 * radius) / CGFloat(last)
            let x = radius + CGFloat(index) * step
            let notch = { (point: CGFloat) in min(last, max(0, Int(((point - radius) / step).rounded()))) }
            ZStack(alignment: .leading) {
                Capsule().fill(Color.heading.opacity(0.12)).strokeBorder(Color.heading.opacity(0.09))
                if level == "max" || level == "persistent" {
                    Capsule().fill(LinearGradient(colors: [
                        Color(red: 0.26, green: 0.44, blue: 1),
                        Color(red: 0.61, green: 0.40, blue: 1),
                        Color(red: 0.43, green: 0.36, blue: 1)
                    ], startPoint: .leading, endPoint: .trailing))
                    .overlay { stars }
                    .mask(alignment: .leading) { Rectangle().frame(width: x) }
                } else {
                    if index > 0 {
                        Capsule().fill(Color(red: 0.03, green: 0.52, blue: 1))
                            .mask(alignment: .leading) { Rectangle().frame(width: x) }
                    }
                    ForEach(levels.indices, id: \.self) { i in
                        if levels[i] != "persistent" {
                            Circle().fill(i < index ? Color.white.opacity(0.55) : Color.heading.opacity(0.37))
                                .frame(width: 3.5, height: 3.5).offset(x: radius + CGFloat(i) * step - 1.75)
                        }
                    }
                }
                if levels.last == "persistent" {
                    Image(systemName: "infinity").font(.caption.bold()).foregroundStyle(Color.action)
                        .frame(width: 2 * radius).offset(x: CGFloat(last) * step)
                }
            }
            .frame(height: 2 * radius)
            .overlay(alignment: .leading) {
                Circle().fill(.white).strokeBorder(.black.opacity(0.08), lineWidth: 0.5)
                    .frame(width: 23, height: 23).shadow(color: .black.opacity(0.25), radius: 2, y: 1)
                    .overlay {
                        if level == "persistent" {
                            Image(systemName: "infinity").font(.caption.bold()).foregroundStyle(.indigo)
                        }
                    }
                    .scaleEffect(drag != nil ? 1.1 : hovered ? 1.05 : 1)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: hovered || drag != nil)
                    .offset(x: x - 11.5)
            }
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .onHover { hovered = $0 }
            .gesture(DragGesture(minimumDistance: 0)
                .updating($drag) { event, value, _ in value = notch(event.location.x) }
                .onEnded { event in
                    focused = true
                    commit(notch(event.location.x))
                })
        }
        .frame(width: fallback == nil ? 198 : 218, height: 32)
        .padding(.horizontal, 5)
        .focusable(interactions: .edit).focused($focused)
        .focusEffectDisabled().keyOutline(focused)
        .onKeyPress(keys: [.leftArrow, .rightArrow]) { key in
            guard key.unmodified else { return .ignored }
            commit(index + (key.key == .leftArrow ? -1 : 1))
            return .handled
        }
        .accessibilityRepresentation {
            Slider(value: Binding(get: { Double(index) }, set: { commit(Int($0.rounded())) }),
                   in: 0...Double(last), step: 1) { Text(title) }
                .accessibilityValue(label)
        }
        .help("\(title): \(label). \(levels.joined(separator: " · "))")
    }

    var body: some View {
        let caption = Text(label).font(.callout.weight(.medium)).foregroundStyle(tint)
        if let fallback {
            HStack(spacing: 10) {
                track
                VStack(alignment: .leading, spacing: 0) {
                    caption
                    if selection.isEmpty && drag == nil {
                        Text("Fallback").font(.caption2).foregroundStyle(Color.muted)
                    }
                }.frame(width: 86, alignment: .leading)
                ResetButton(title: title, defaultValue: fallback, keyStop: true) { save("") }
                    .disabled(selection.isEmpty).opacity(selection.isEmpty ? 0 : 1)
            }
        } else {
            VStack(spacing: 2) {
                HStack {
                    Text(title).font(.callout.weight(.medium))
                    Spacer()
                    caption
                }.padding(.horizontal, 5)
                track
            }
        }
    }
}

struct FallbackThinking: View {
    @Environment(Setup.self) private var setup
    let data: ModelSettings

    var body: some View {
        ThinkingSlider(title: "Fallback thinking", levels: data.levels, selection: data.thinking) {
            setup.modelStore.save(.thinking($0))
        }
        .padding(.horizontal, 5).padding(.top, 6)
        .disabled(!setup.canEditModels)
    }
}

private struct ScopeEditor: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(Setup.self) var setup
    @Bindable var draft: ModelScopeDraft
    @State private var query = ""
    @State private var candidate: String?
    @FocusState private var searching: Bool

    private var matches: [String] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let included = Set(draft.patterns.map { pattern in
            draft.original.rows.first { $0.pattern == pattern }?.name ?? pattern
        })
        var results = (setup.modelStore.catalog.value ?? []).filter {
            !included.contains($0) && (term.isEmpty || $0.localizedCaseInsensitiveContains(term))
        }
        if term.contains("/") || term.contains("*"), !term.contains(where: \.isWhitespace),
           !included.contains(term), !draft.patterns.contains(term), !results.contains(term) {
            results.append(term)
        }
        return results
    }

    private func remove() {
        guard let selected = draft.selected else { return }
        draft.patterns.remove(at: selected)
        draft.selected = nil
    }

    private func add() {
        guard let candidate else { return }
        draft.add(candidate)
        query = ""
        self.candidate = nil
        searching = true
    }

    var body: some View {
        let results = matches
        VStack(alignment: .leading, spacing: 14) {
            Text("Edit scoped models").font(.title2.weight(.semibold)).foregroundStyle(Color.heading)
            HStack(alignment: .top, spacing: 16) {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Cycle order").sectionTitle().frame(height: 32)
                    List(Array(draft.patterns.enumerated()), id: \.offset, selection: $draft.selected) { i, pattern in
                        HStack {
                            if i == 0 && draft.hasPinnedDefault {
                                Image(systemName: "star.fill").foregroundStyle(Color.action).help("Default for new sessions")
                            }
                            Text(pattern).lineLimit(2).help(pattern)
                            Spacer()
                            if !draft.original.patterns.contains(pattern) {
                                Text("New").font(.caption).foregroundStyle(Color.action)
                            }
                        }.tag(i)
                    }.onDeleteCommand(perform: remove).followSelection(draft.selected).panel()
                    .overlay {
                        if draft.patterns.isEmpty { Text("All available models").foregroundStyle(Color.muted) }
                    }
                    HStack {
                        Button { draft.move(-1) } label: { Label("Up", systemImage: "arrow.up") }
                            .keyboardShortcut(.upArrow, modifiers: .command).disabled(!draft.canMove(-1))
                        Button { draft.move(1) } label: { Label("Down", systemImage: "arrow.down") }
                            .keyboardShortcut(.downArrow, modifiers: .command).disabled(!draft.canMove(1))
                        Spacer()
                        Button("Remove", action: remove).disabled(draft.selected == nil)
                    }.buttonStyle(KeyButton())
                }
                VStack(alignment: .leading, spacing: 10) {
                    SearchInput(title: "Search or enter provider/model", query: $query, focus: $searching)
                        .background { Button("Find") { searching = true }.keyboardShortcut("f").hidden() }
                        .onSubmit(add)
                        .onChange(of: results) { candidate = query.isEmpty ? nil : results.first }
                        .onKeyPress(keys: [.upArrow, .downArrow]) { key in
                            candidate = results.moving(from: candidate, backwards: key.key == .upArrow)
                            return .handled
                        }
                    List(results, id: \.self, selection: $candidate) { id in
                        Text(id).lineLimit(2).help(id).tag(id).id(id)
                    }.followSelection(candidate).panel()
                    HStack {
                        if let error = setup.modelStore.catalog.error {
                            Text("Catalogue unavailable").foregroundStyle(Color.muted).help(error)
                            Button("Retry") { Task { await setup.modelStore.loadCatalog() } }.buttonStyle(KeyButton())
                        }
                        Spacer()
                        Button("Add model", action: add)
                            .buttonStyle(KeyButton()).disabled(candidate == nil)
                    }
                }
            }.frame(height: 310).scrollContentBackground(.hidden)
            Text("The starred default stays first. Select another model and use ⌘↑ or ⌘↓ to change the Control + P order. An empty list uses all available models. You may need to sign in to a new provider.")
                .foregroundStyle(Color.bodyText).fixedSize(horizontal: false, vertical: true)
            if case .failed(let error) = draft.state {
                VStack(alignment: .leading, spacing: 4) {
                    Text(error).foregroundStyle(Color.bodyText).textSelection(.enabled).lineLimit(3).help(error)
                    Text("To load the list from Pi, cancel your edits and refresh.").foregroundStyle(Color.muted)
                }.fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.buttonStyle(KeyButton()).keyboardShortcut(.cancelAction)
                Button("Save") {
                    Task {
                        guard await draft.save(in: setup.modelStore) else { return }
                        setup.browser.modelQuery = ""
                        setup.browser.selections[.models] = draft.selected.map(String.init)
                        dismiss()
                    }
                }.buttonStyle(KeyButton()).buttonStyle(ActionButton(primary: true)).keyboardShortcut("s")
                    .disabled(!draft.changed)
            }
        }.padding(22).frame(width: 750).background(Color.pane)
        .disabled(draft.saving).interactiveDismissDisabled(draft.saving)
        .task { searching = true }
    }
}

extension ModelSettings {
    static let addID = "add-scoped-model"

    func sections(matching query: String) -> [BrowserSection] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        func matches(_ text: String) -> Bool { term.isEmpty || text.localizedCaseInsensitiveContains(term) }
        let action = BrowserRow(id: Self.addID, title: "Add scoped model…", help: "Search all models and add one to your cycle",
                                feature: nil, symbol: "plus.circle")
        let scope = savedIndicesInCycleOrder.compactMap { savedIndex -> BrowserRow? in
            let row = rows[savedIndex]
            let isDefault = row.name == current
            let subtitle = row.model.map { model in
                [model.provider, model.level ?? thinking, model.personal == true ? "Personal" : nil]
                    .compactMap { $0 }.joined(separator: " · ")
            } ?? "Pattern"
            let terms = [row.pattern, subtitle, isDefault ? "default" : "", row.isCodexAstra ? "/persistent ∞" : ""]
            guard matches(terms.joined(separator: " ")) else { return nil }
            return BrowserRow(id: String(savedIndex), title: row.title,
                              help: isDefault ? "Default for new sessions: \(row.pattern)" : row.pattern,
                              feature: nil, symbol: isDefault ? "star.fill" : nil, subtitle: subtitle)
        }
        let add = matches(action.title) ? action : nil
        guard !scope.isEmpty || add != nil else { return [] }
        return [BrowserSection(title: "Scoped models", rows: scope, action: add)]
    }
}

struct ModelPreferences: View {
    @Environment(Setup.self) private var setup
    @State private var draft: ModelScopeDraft?
    @FocusState private var list: Bool
    @FocusState private var detail: Bool
    @State private var confirmPersistent = false

    var body: some View {
        @Bindable var browser = setup.browser
        let store = setup.modelStore
        let data = store.displayed
        let models = data?.sections(matching: browser.modelQuery) ?? []
        let providers = setup.browserSections(on: .models, query: browser.modelQuery)
        BrowserPage(page: .models, sections: models + providers, query: $browser.modelQuery, list: $list,
                    horizontal: { id, back in
            guard let id, let savedIndex = Int(id), setup.canEditModels else { return }
            store.adjustThinking(at: savedIndex, backwards: back, codexEnabled: setup.codexEnabled) { confirmPersistent = true }
        }, activate: { id in
            if id == ModelSettings.addID {
                if let data, setup.canEditModels && !store.saving { draft = ModelScopeDraft(data) }
            } else { detail = true }
        }) {
            EmptyView()
        } detail: { row in
            if let item = row.feature {
                FeatureDetail(item: item, detailFocused: $detail).id(item.id)
            } else if let data {
                ModelDetail(data: data, savedIndex: Int(row.id), focused: $detail, draft: $draft, confirmPersistent: $confirmPersistent)
                    .id(row.id).disabled(!setup.canEditModels)
            }
        }
        .alert("Start a Persistent Astra session?", isPresented: $confirmPersistent) {
            Button("Cancel", role: .cancel) {}
            Button("Open in Terminal") { setup.open("Persistent") }.disabled(!setup.codexEnabled)
        } message: {
            Text("Opens a new Pi session with /persistent on. This can use much more quota. Your saved thinking level stays the same.")
        }
        .sheet(item: $draft) { ScopeEditor(draft: $0) }
        .task { await store.loadCatalog() }
    }
}

private struct ModelDetail: View {
    @Environment(Setup.self) private var setup
    let data: ModelSettings
    let savedIndex: Int?
    @FocusState.Binding var focused: Bool
    @Binding var draft: ModelScopeDraft?
    @Binding var confirmPersistent: Bool
    @State private var popup = KeyPopup.Popup(frame: .zero, pullsDown: false)

    var body: some View {
        let store = setup.modelStore
        let editList = Button(savedIndex == nil ? "Add scoped model…" : "Edit cycle…") {
            draft = ModelScopeDraft(data, selected: savedIndex)
        }.buttonStyle(KeyButton()).focused($focused).disabled(store.saving)
        if let savedIndex, let position = data.savedIndicesInCycleOrder.firstIndex(of: savedIndex) {
            let row = data.rows[savedIndex]
            DetailPane(title: row.title, feature: nil,
                       metadata: "Model \(position + 1) of \(data.rows.count) · ⌃P to cycle in Pi",
                       summary: row.model.map { $0.name + ($0.personal == true ? " · Personal" : "") }
                            ?? "This pattern selects models in Pi. Edit the cycle to change it.") {
                HStack {
                    if row.name == data.current {
                        Label("Default for new sessions", systemImage: "star.fill").foregroundStyle(Color.action)
                    } else if let name = row.name {
                        Button {
                            let write = store.save(.model(name))
                            Task {
                                // A failed save shows in the store; only a saved default moves the selection.
                                guard (try? await write.value) != nil else { return }
                                setup.browser.selections[.models] = "0"
                            }
                        } label: {
                            Label("Set as default", systemImage: "star")
                        }.buttonStyle(KeyButton()).disabled(store.saving)
                    }
                    Spacer()
                    editList
                }
                if !data.choices.contains(data.current) {
                    Text("Pi starts with the first available model in this list.").foregroundStyle(Color.muted)
                }
                if let model = row.model {
                    Rule()
                    Text("Provider").sectionTitle()
                    KeyPopup(popup: popup, title: "Provider for \(model.id)", labels: model.providers,
                             selection: model.providers.firstIndex(of: model.provider)) { i in
                        guard model.providers.indices.contains(i) else { return }
                        let next = model.providers[i]
                        if next != model.provider { store.save(.provider(next, for: model.name)) }
                    }.frame(width: 240).keyControl { popup.performClick(nil) }
                        .disabled(model.providers.count == 1 || store.saving)
                        .help("Change provider for \(model.id). You need access to the provider you choose.")
                    Text("Default thinking for this model").sectionTitle()
                    ThinkingSlider(title: "Thinking for \(model.name)", levels: row.stops(data.levels, codexEnabled: setup.codexEnabled),
                                   selection: model.level ?? "", fallback: data.thinking) { level in
                        if level == "persistent" { confirmPersistent = true }
                        else { store.save(.modelThinking(level, for: model.name)) }
                    }
                    Text(model.level == nil ? "Uses the fallback. Drag or use ← and → to set a level just for this model."
                             : "Drag or use ← and → to change it. Reset to follow the fallback (\(data.thinking)).")
                        .foregroundStyle(Color.bodyText)
                }
                if row.isCodexAstra {
                    Rule()
                    Label("Persistent", systemImage: "infinity").sectionTitle()
                    if setup.codexEnabled {
                        Text("Move past Max to open a new session for long tasks. Persistent replaces thinking for that session and can use much more quota.")
                            .foregroundStyle(Color.bodyText)
                        CommandRow(command: "/persistent on", hint: "In Pi")
                    } else {
                        Text("Turn on Pi Codex Provider to use Persistent.").foregroundStyle(Color.bodyText)
                    }
                }
            }
        } else {
            DetailPane(title: "Add scoped model", feature: nil, metadata: "⌃P to cycle in Pi",
                       summary: data.rows.isEmpty ? "Pi currently cycles through all available models. Add models to limit the cycle."
                           : "Search all models, choose Add model, then Save. Models outside the Vibes list are marked Personal.") {
                editList
            }
        }
    }
}
