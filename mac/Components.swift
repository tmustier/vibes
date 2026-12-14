import SwiftUI

struct BrowserPage<Filters: View, Detail: View>: View {
    @Environment(Setup.self) private var setup
    let page: Page
    let sections: [BrowserSection]
    @Binding var query: String
    let list: FocusState<Bool>.Binding
    @FocusState private var searching: Bool
    var preferred: String?
    var comparing = false
    var filter: (name: String?, clear: () -> Void)?
    var select: ((String) -> Void)?
    var horizontal: ((String?, Bool) -> Void)?
    var cycle: ((Bool) -> Void)?
    var escape: (() -> Bool)?
    let activate: (String) -> Void
    @ViewBuilder let filters: Filters
    @ViewBuilder let detail: (BrowserRow) -> Detail

    private func choose(_ id: String) {
        list.wrappedValue = true
        setup.browser.selections[page] = id
        select?(id)
    }

    var body: some View {
        let rows = BrowserRows(sections, selected: setup.browser.selections[page], preferred: preferred)
        let current = rows.current
        let filterName = filter?.name
        let problem = setup.featureStore.problem ?? pageError
        VStack(spacing: 12) {
            HStack(alignment: .top, spacing: 16) {
                VStack(alignment: .leading, spacing: 8) {
                    SearchInput(title: "Search \(page.rawValue)", query: $query, focus: $searching, hasFilter: filter != nil)
                        .onKeyPress(keys: [.upArrow, .downArrow, .return]) { key in
                            guard key.unmodified else { return .ignored }
                            list.wrappedValue = true
                            return .handled
                        }
                        .overlay(alignment: .trailing) {
                            if filter != nil {
                                Menu { filters } label: {
                                    Image(systemName: filterName == nil ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
                                }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().padding(.trailing, 8)
                                    .help(filterName ?? "Filter").accessibilityLabel("Filter")
                            }
                        }
                    if let filterName {
                        Button { filter?.clear(); list.wrappedValue = true } label: {
                            Label(filterName, systemImage: "xmark.circle.fill").font(.callout).foregroundStyle(Color.action)
                        }.buttonStyle(.plain).help("Clear filters")
                    }
                    if page == .models, let data = setup.modelStore.displayed {
                        FallbackThinking(data: data)
                    }
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 2) {
                            ForEach(sections) { section in
                                HStack(spacing: 6) {
                                    Text(section.title).layoutPriority(1)
                                    Text(String(section.rows.count)).monospacedDigit()
                                    Rule()
                                }.font(.callout.weight(.semibold)).foregroundStyle(Color.muted)
                                    .padding(.leading, 10).padding(.vertical, 6)
                                    .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
                                ForEach(section.items) { row in
                                    BrowserRowButton(row: row, selected: row.id == current?.id,
                                                     focused: list.wrappedValue, comparing: comparing,
                                                     choose: row.id == section.action?.id ? activate : choose)
                                        .id(row.id)
                                }
                            }
                        }
                    }
                    .followSelection(current?.id)
                    .focusable(interactions: .edit)
                    .focused(list)
                    .focusEffectDisabled()
                    .task { list.wrappedValue = true }
                    .onKeyPress(phases: [.down, .repeat]) { key in
                        guard list.wrappedValue, key.unmodified else { return .ignored }
                        switch key.key {
                        case .upArrow, .downArrow:
                            if let id = rows.ids.moving(from: current?.id, backwards: key.key == .upArrow) { choose(id) }
                        case .leftArrow, .rightArrow:
                            guard let horizontal else { return .ignored }
                            horizontal(current?.id, key.key == .leftArrow)
                        case .space, .return:
                            guard let current else { return .ignored }
                            guard key.phase == .down else { return .handled }
                            if key.key == .return { activate(current.id) }
                            else if !comparing, let feature = current.feature { setup.toggle(feature.id) }
                        default: return .ignored
                        }
                        return .handled
                    }
                    .onKeyPress(keys: [.tab, .backTab]) { key in
                        guard let cycle, key.allowsTyping else { return .ignored }
                        cycle(key.key == .backTab || key.modifiers.contains(.shift))
                        return .handled
                    }
                    .onKeyPress(characters: .alphanumerics.union(.punctuationCharacters).union(.symbols), phases: .down) { key in
                        guard key.allowsTyping else { return .ignored }
                        searching = true
                        // Focus selects the current text. Append after that selection.
                        DispatchQueue.main.async { query += key.characters }
                        return .handled
                    }
                }.frame(width: 228)
                Color.edge.frame(width: 1)
                VStack(alignment: .leading, spacing: 12) {
                    if let problem {
                        ScrollView { Text(problem).textSelection(.enabled) }.frame(maxHeight: 80)
                        if setup.featureStore.problem != nil {
                            Button("Retry") { Task { await setup.refresh(retry: true) } }.buttonStyle(KeyButton())
                        }
                    }
                    if let current {
                        detail(current)
                    } else if loading {
                        ProgressView()
                    } else if page == .extensions && setup.library?.snapshot == nil {
                        ContentUnavailableView("No startup record", systemImage: "arrow.clockwise",
                                               description: Text("Refresh to check this Mac."))
                    } else if problem == nil {
                        ContentUnavailableView {
                            Label("No matches", systemImage: "magnifyingglass")
                        } actions: {
                            if !query.isEmpty || filterName != nil {
                                Button("Clear filters") {
                                    query = ""
                                    filter?.clear()
                                    list.wrappedValue = true
                                }.buttonStyle(KeyButton())
                            }
                        }
                    }
                }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
            HStack(spacing: 12) {
                Text(comparing ? "Vibes defaults · preview only" :
                     current == nil ? "Press Escape to clear search." :
                     current?.feature == nil ? "↑ ↓ to browse. Return for details." : "↑ ↓ to browse. Space to toggle. Return for details.")
                Spacer(minLength: 0)
                Text(setup.featureStore.status)
                    .foregroundStyle(setup.featureStore.state == .saved ? Color.action : Color.muted)
                    .fixedSize()
            }.font(.callout).foregroundStyle(Color.muted)
        }
        .onReceive(setup.browser.findRequests(for: page)) { _ in searching = true }
        .onKeyPress(.escape) {
            switch BrowserState.escape(searching: searching, query: query, listFocused: list.wrappedValue,
                                       filtered: filterName != nil) {
            case .clearSearch: query = ""; list.wrappedValue = true
            case .focusList: list.wrappedValue = true
            case .clearFilters: filter?.clear()
            case .page: return escape?() == true ? .handled : .ignored
            }
            return .handled
        }
    }

    private var pageError: String? {
        switch page {
        case .skills, .extensions: setup.libraryError
        case .appearance: setup.refreshes.preview.error
        case .models: setup.modelStore.error
        default: nil
        }
    }

    private var loading: Bool {
        switch page {
        case .skills, .extensions: setup.library == nil && pageError == nil
        case .models: setup.modelStore.settings == nil && pageError == nil
        default: setup.featureStore.state == .reading
        }
    }

}

private struct BrowserRowButton: View {
    let row: BrowserRow
    let selected, focused, comparing: Bool
    let choose: (String) -> Void

    var body: some View {
        let enabled = row.feature.map { comparing ? $0.bundleEnabled : $0.enabled } ?? row.status
        return Button { choose(row.id) } label: {
            HStack(spacing: 6) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title).lineLimit(1).truncationMode(.middle).minimumScaleFactor(0.9)
                    if let subtitle = row.subtitle {
                        Text(subtitle).font(.caption).foregroundStyle(Color.muted).lineLimit(1)
                    }
                }.padding(.vertical, row.subtitle == nil ? 0 : 5)
                Spacer(minLength: 0)
                if let symbol = row.symbol { Image(systemName: symbol).font(.caption) }
                if row.feature?.personal == true && !comparing {
                    Image(systemName: "arrow.uturn.backward").font(.caption).accessibilityLabel("Override")
                }
                if let enabled {
                    Image(systemName: enabled ? "circle.fill" : "circle").font(.system(size: 7))
                        .foregroundStyle(enabled ? Color.action : Color.muted)
                        .accessibilityLabel(enabled ? "On" : "Off")
                }
            }
        }.buttonStyle(NavigationStyle(selected: selected))
            .help(row.help).keyOutline(focused && selected)
            .contextMenu {
                if !comparing, let feature = row.feature { FeatureChoices(feature: feature) }
            }
    }
}

struct NavigationStyle: ButtonStyle {
    var selected = false
    @State private var hovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(selected ? Color.action : hovered ? Color.heading : Color.bodyText)
            .padding(.horizontal, 10).frame(minHeight: 31)
            .contentShape(Rectangle())
            .selectionFill(selected || configuration.isPressed, hovered: hovered)
            .onHover { hovered = $0 }
            .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct ExamplePanel<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 9) { content }
            .font(.callout).foregroundStyle(Color.heading).fixedSize(horizontal: false, vertical: true)
            .padding(14).frame(maxWidth: .infinity, alignment: .leading).panel()
    }
}

struct DetailHeader: View {
    let title: String
    let feature: Feature?
    let metadata: String
    let summary: String
    var switchFocus: FocusState<Bool>.Binding?
    var comparing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(title).font(.title2.weight(.semibold)).foregroundStyle(Color.heading)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 4)
                if let feature {
                    if comparing {
                        Text(feature.bundleEnabled ? "On by default" : "Off by default").foregroundStyle(Color.action)
                    } else {
                        let control = FeatureSwitch(feature: feature, keyStop: true)
                        if let switchFocus { control.focused(switchFocus) } else { control }
                    }
                }
            }.frame(minHeight: 28)
            Text(metadata).font(.callout).foregroundStyle(Color.muted).textSelection(.enabled)
            Text(summary).foregroundStyle(Color.bodyText).lineSpacing(2).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct DetailPane<Content: View>: View {
    let title: String
    let feature: Feature?
    let metadata: String
    let summary: String
    var switchFocus: FocusState<Bool>.Binding?
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                DetailHeader(title: title, feature: feature, metadata: metadata, summary: summary, switchFocus: switchFocus)
                content
            }.fixedSize(horizontal: false, vertical: true).padding(.trailing, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
        }.followControls()
    }
}

struct SearchInput: View {
    let title: String
    @Binding var query: String
    let focus: FocusState<Bool>.Binding
    var hasFilter = false

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(Color.muted)
            TextField(title, text: $query, prompt: Text(title).foregroundColor(.muted))
                .textFieldStyle(.plain).autocorrectionDisabled().focused(focus)
            if !query.isEmpty {
                Button { query = ""; focus.wrappedValue = true } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain).foregroundStyle(Color.muted).accessibilityLabel("Clear search")
            }
        }.padding(.trailing, hasFilter ? 24 : 0).padding(.horizontal, 10).frame(height: 32).panel().keyOutline(focus.wrappedValue)
    }
}

struct ChoiceBar<Value: Hashable>: View {
    let choices: [Value]
    let selection: Value
    let title: (Value) -> String
    let select: (Value) -> Void

    var body: some View {
        HStack(spacing: 2) {
            ForEach(choices, id: \.self) { choice in
                let selected = choice == selection
                Button { select(choice) } label: {
                    Text(title(choice)).font(.body.weight(.medium)).lineLimit(1)
                        .padding(.horizontal, 10).frame(height: 26)
                        .foregroundStyle(selected ? Color.action : Color.bodyText)
                        .selectionFill(selected).contentShape(Rectangle())
                }.buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }.padding(3).background(Color.ink.opacity(0.05), in: .rect(cornerRadius: 9))
    }
}

struct CommandRow: View {
    let command: String
    var hint: String?
    var focus: FocusState<Bool>.Binding?

    var body: some View {
        HStack {
            Text(command).foregroundStyle(Color.action)
            if let hint { Text(hint).foregroundStyle(Color.muted) }
            Spacer(minLength: 0)
            let button = CopyCommand(command: command).fixedSize()
            if let focus { button.focused(focus) } else { button }
        }.font(.body.monospaced()).textSelection(.enabled)
    }
}

struct CopyCommand: View {
    let command: String
    @State private var copied = false

    static func copy(_ command: String, to board: NSPasteboard) -> Bool {
        board.clearContents()
        return board.setString(command, forType: .string)
    }

    var body: some View {
        Button { copied = Self.copy(command, to: .general) } label: {
            Label(copied ? "Copied" : "Copy command", systemImage: copied ? "checkmark" : "doc.on.doc")
        }.buttonStyle(KeyButton()).help("Copy \(command)")
            .accessibilityLabel(copied ? "Copied \(command)" : "Copy \(command)")
            .task(id: copied) {
                guard copied else { return }
                // agent-default (not a user rule): 2026-12-12. Brief confirmation, not clipboard state.
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                copied = false
            }
    }
}
