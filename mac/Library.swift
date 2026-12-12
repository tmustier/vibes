import SwiftUI

enum LibraryFilter: String, CaseIterable {
    case all = "All", skills = "Skills", prompts = "Prompts"
}

struct LibraryLink {
    let filter: LibraryFilter
    let name: String?
}

struct LibraryItem: Decodable, Identifiable {
    let name, description, source: String
    let path, feature, hint, example: String?
    let loaded, inContext: Bool?

    var id: String { feature.map { "bundle:" + $0 } ?? name }
    var prompt: Bool { name.hasPrefix("/") }
    var command: String { prompt ? name : "/skill:" + name }
    var file: URL? { path.map { URL(filePath: $0) } }

    func copyCommand(to board: NSPasteboard) -> Bool {
        board.clearContents()
        return board.setString(command, forType: .string)
    }

    var status: String {
        switch loaded {
        case true: "Loaded"
        case false: "Not loaded"
        case nil: "Not checked"
        }
    }
    var usage: String {
        if prompt { return "Paste the command into Pi to use this prompt template." }
        if inContext == false { return "Call this skill by name. Pi doesn’t see its description automatically." }
        return "Pi can pick this skill for a matching task. To ask for it directly, put this command before your request."
    }

    func matches(_ filter: LibraryFilter, _ query: String) -> Bool {
        if filter != .all && prompt != (filter == .prompts) { return false }
        return query.isEmpty || [command, description, source].contains { $0.localizedCaseInsensitiveContains(query) }
    }

    func sample(_ info: Capability?) -> String? {
        if let example, !example.isEmpty { return example }
        if let info { return info.prompt }
        guard source == "Vibes" else { return nil }
        switch name {
        case "amp-orbs": return "Ask an Amp orb to review my changes while I run the tests."
        case "artifact-design": return "Turn this project plan into a one-page Claude artifact."
        case "artifact-capabilities": return "Let the team save comments on this Claude artifact."
        case "bro": return "Explain your last answer in plain English."
        case "internal-meeting-review": return "Which questions went unanswered in our team meeting?"
        case "theory-of-mind": return "Check whether a new starter could follow these instructions."
        case "unslop": return "Find the generic phrases in this landing page."
        case "/create-goal": return "/create-goal Fix the failing tests and verify the build."
        case "ask-granola": return "What did we agree in yesterday’s planning meeting?"
        case "google-workspace-stack": return "Find the project plan in Drive and summarise the open questions."
        case "linkedin-lookup": return "What does the company on this LinkedIn page do?"
        case "visual-verify": return "Check that this page still fits on a phone."
        case "socratic-tutor": return "Quiz me on how compound interest works."
        case "/do-less": return "/do-less Review the changes on this branch."
        case "/papercuts-review", "/papercuts-harvest": return name + " What slowed down onboarding this week?"
        default: return nil
        }
    }
}

struct LibraryData: Decodable {
    let snapshot: String?
    let items: [LibraryItem]

    func results(_ filter: LibraryFilter, _ search: String) -> [LibraryItem] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return items.filter { $0.matches(filter, query) }
    }
}

extension Installation {
    func library() async throws -> LibraryData {
        let bridge = Bundle.main.resourceURL!.appending(path: "library.mjs")
        let data = try await run(["node", bridge.path, root.path])
        return try JSONDecoder().decode(LibraryData.self, from: data)
    }
}

struct ResourceLibrary: View {
    @EnvironmentObject private var setup: Setup
    let link: LibraryLink?
    @FocusState private var listFocused: Bool
    private var filter: LibraryFilter { setup.libraryFilter }
    private var search: String { setup.libraryQuery }
    @FocusState private var searching: Bool
    @FocusState private var detailFocused: Bool
    private var selected: String? {
        get { setup.selections[.skills] }
        nonmutating set { setup.selections[.skills] = newValue }
    }
    @State private var data: LibraryData?
    @State private var error: String?

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                if link != nil {
                    Button { setup.backToStartup() } label: { Label("Startup", systemImage: "chevron.left") }
                        .buttonStyle(KeyButton())
                }
                if setup.step != nil { Text(Page.skills.rawValue).font(.headline) }
                Spacer()
                if let date = data?.snapshot {
                    Text("Startup snapshot · " + date).help("Local startup inventory. Project resources aren’t included.")
                } else if data != nil {
                    Text("Bundled resources only. No local startup inventory found.")
                }
            }.font(.callout).foregroundStyle(Color.muted)
            if let problem = setup.problem ?? error {
                Text(problem).textSelection(.enabled)
            }
            if let data {
                let matches = data.results(filter, search)
                let current = matches.first { $0.id == selected } ?? matches.first
                HStack(alignment: .top, spacing: 16) {
                    VStack(spacing: 12) {
                        TextField("Search skills and prompts", text: $setup.libraryQuery)
                            .textFieldStyle(.roundedBorder).focused($searching).keyOutline(searching)
                            .searchKeys(list: $listFocused)
                            .background { Button("") { searching = true }.keyboardShortcut("f").hidden() }
                        Picker("Show", selection: $setup.libraryFilter) {
                            ForEach(LibraryFilter.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                        }.labelsHidden().pickerStyle(.segmented)
                        ScrollView {
                            VStack(alignment: .leading, spacing: 2) {
                                forSection("Skills", matches.filter { !$0.prompt }, current)
                                forSection("Prompts", matches.filter(\.prompt), current)
                            }
                        }
                        .followSelection(current?.id)
                        .rowKeys(focus: $listFocused, ids: matches.map(\.id), current: current?.id,
                                 select: { selected = $0 }, horizontal: { back in
                            setup.libraryFilter = LibraryFilter.allCases.moving(from: filter, backwards: back) ?? filter
                        }, activate: { _ in detailFocused = true }, toggle: { _ in
                            if let id = current?.feature { setup.toggle(id) }
                        })
                        .cycleTabs(filter) { setup.libraryFilter = $0 }
                        .typeToFilter($setup.libraryQuery, search: $searching)
                        if filter != .prompts, let sharing = setup.feature("agent-skills") {
                            Rule()
                            HStack {
                                Text("Share skills").fontWeight(.medium)
                                Spacer()
                                FeatureSwitch(feature: sharing, keyStop: true)
                            }
                            Text(sharing.description.1)
                                .font(.callout).foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true)
                        }
                    }.frame(width: 224)
                    Divider()
                    if let current {
                        LibraryDetail(item: current, firstControl: $detailFocused).id(current.id)
                    } else {
                        ContentUnavailableView("No matches", systemImage: "magnifyingglass",
                                               description: Text("Try another name or choose All."))
                            .frame(maxWidth: .infinity)
                    }
                }
            } else if error == nil { ProgressView() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .task {
            do {
                let entries = try await setup.installation.library()
                if let name = link?.name {
                    selected = entries.items.first { $0.name == name && $0.loaded != false }?.id
                }
                data = entries
            } catch { self.error = error.localizedDescription }
        }
        .onKeyPress(.escape) {
            if !listFocused && !searching { listFocused = true }
            else if !search.isEmpty || searching {
                setup.libraryQuery = ""
                listFocused = true
            } else if link != nil { setup.backToStartup() }
            else { return .ignored }
            return .handled
        }
        .onChange(of: search) { selected = nil }
        .onChange(of: filter) { selected = nil }
    }

    @ViewBuilder private func forSection(_ title: String, _ entries: [LibraryItem], _ current: LibraryItem?) -> some View {
        if !entries.isEmpty {
            HStack {
                Text(title.uppercased()).tracking(1)
                Text(String(entries.count))
                Rule()
            }.font(.system(size: 10, weight: .bold)).foregroundStyle(Color.action)
                .padding(.leading, 9).padding(.vertical, 6)
            ForEach(entries) { item in
                Button { listFocused = true; selected = item.id } label: {
                    HStack {
                        Text(item.name).lineLimit(1).truncationMode(.middle)
                        Spacer(minLength: 0)
                        if item.loaded == false { Text("Not loaded").font(.caption) }
                        else if item.feature != nil { Image(systemName: "switch.2").font(.caption) }
                    }.frame(height: 29).padding(.horizontal, 9).contentShape(Rectangle())
                }.buttonStyle(NavigationStyle(selected: current?.id == item.id))
                    .accessibilityAddTraits(current?.id == item.id ? .isSelected : [])
                    .keyOutline(listFocused && current?.id == item.id)
                    .help(item.description).id(item.id)
            }
        }
    }
}

private struct LibraryDetail: View {
    @EnvironmentObject private var setup: Setup
    let item: LibraryItem
    let firstControl: FocusState<Bool>.Binding
    @FocusState private var instructionsFocused: Bool
    @FocusState private var finderFocused: Bool
    @State private var editorMenu = KeyPopup.Popup(frame: .zero, pullsDown: true)
    @State private var editors: [URL] = []
    @State private var expanded = false
    @State private var markdown: String?
    @State private var copied = false
    @State private var confirmInstall = false

    var body: some View {
        let feature = item.feature.flatMap { setup.feature($0) }
        let info = feature.map { LocalTools(setup.installation, helpers: nil).details($0.id, piComputerEnabled: false) }
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text(item.name).font(.title2.weight(.semibold)).foregroundStyle(Color.heading)
                    Spacer()
                    if let feature { FeatureSwitch(feature: feature, keyStop: true) }
                }
                HStack(spacing: 7) {
                    Circle().fill(item.loaded == true ? Color.ready : Color.muted).frame(width: 6, height: 6)
                    Text(item.status)
                    Text("·")
                    Text(item.prompt ? "Prompt template" : "Skill")
                    Text("·")
                    Text(item.source)
                }.font(.callout).foregroundStyle(Color.muted)
                if let feature, let loaded = item.loaded, feature.enabled != loaded {
                    Text("The switch is \(feature.enabled ? "on" : "off"). Run /reload in Pi. The snapshot reflects the last startup inventory.")
                        .font(.callout).foregroundStyle(Color.action)
                }
                Text(item.description.isEmpty ? feature?.description.1 ?? "Description unavailable." : item.description)
                    .foregroundStyle(Color.bodyText).textSelection(.enabled).lineSpacing(3)
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("Use in Pi").font(.headline).foregroundStyle(Color.heading)
                        Spacer()
                        Button {
                            copied = item.copyCommand(to: .general)
                        } label: { Label(copied ? "Copied" : "Copy command", systemImage: copied ? "checkmark" : "doc.on.doc") }
                        .buttonStyle(KeyButton()).focused(firstControl)
                    }
                    HStack {
                        Text(item.command).foregroundStyle(Color.action)
                        if let hint = item.hint, !hint.isEmpty { Text(hint).foregroundStyle(Color.muted) }
                    }.font(.system(.body, design: .monospaced)).textSelection(.enabled)
                    Text(item.usage).foregroundStyle(Color.bodyText)
                    if let sample = item.sample(info) {
                        Rule()
                        Label(sample, systemImage: "text.bubble").textSelection(.enabled)
                    }
                }.padding(14).background(Color.shell, in: .rect(cornerRadius: 10)).panel()
                if let info {
                    Text(info.instructions).foregroundStyle(Color.muted)
                    if let command = info.command { Text(command).font(.body.monospaced()).textSelection(.enabled) }
                    if let tmux = info.prerequisites.first {
                        if tmux.found { Label("tmux installed", systemImage: "checkmark.circle") }
                        else { Button("Install tmux…") { confirmInstall = true }.buttonStyle(KeyButton()).disabled(feature?.enabled != true) }
                    }
                } else {
                    Text("No individual switch in Vibes.").font(.callout).foregroundStyle(Color.muted)
                }
                Rule()
                if let file = item.file {
                    source(file)
                } else {
                    Text("The Markdown file is no longer available.").foregroundStyle(Color.muted)
                }
            }.fixedSize(horizontal: false, vertical: true).padding(.trailing, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .followControls()
        .alert("Install tmux in Terminal?", isPresented: $confirmInstall) {
            Button("Cancel", role: .cancel) {}
            Button("Install") { setup.open("Tmux") }
        }
    }

    private func source(_ file: URL) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            DisclosureGroup(isExpanded: $expanded) {
                if let markdown {
                    Text(markdown).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(12).background(Color.shell)
                }
            } label: {
                Text("Instructions").padding(3).keyControl { expanded.toggle() }.focused($instructionsFocused)
                    // AppKit skips controls outside the visible portion of a long disclosure.
                    .onKeyPress(keys: [.tab]) { key in
                        guard expanded, key.unmodified else { return .ignored }
                        finderFocused = true
                        return .handled
                    }
            }.fontWeight(.medium)
            .onChange(of: expanded) {
                markdown = expanded ? (try? String(contentsOf: file, encoding: .utf8)) ?? "Couldn’t read this file." : nil
            }
            Text((file.path as NSString).abbreviatingWithTildeInPath)
                .textSelection(.enabled).font(.caption.monospaced()).foregroundStyle(Color.muted)
            HStack {
                Button { NSWorkspace.shared.activateFileViewerSelecting([file]) } label: {
                    Label("Show in Finder", systemImage: "folder")
                }.buttonStyle(KeyButton()).focused($finderFocused)
                    .onKeyPress(keys: [.tab, "\u{19}"]) { key in
                        guard expanded, key.modifiers == .shift else { return .ignored }
                        instructionsFocused = true
                        return .handled
                    }
                Button { editorMenu.performClick(nil) } label: { Label("Open in editor", systemImage: "pencil") }
                    .buttonStyle(KeyButton()).disabled(editors.isEmpty)
                    .onAppear {
                        editors = LSCopyApplicationURLsForURL(file as CFURL, .editor)?.takeRetainedValue() as? [URL] ?? []
                    }
                    .background {
                        let labels = ["Open in editor"] + editors.map { $0.deletingPathExtension().lastPathComponent }
                        KeyPopup(popup: editorMenu, title: "Open in editor", labels: labels, selection: nil) { [editors, setup] index in
                            guard editors.indices.contains(index - 1) else { return }
                            NSWorkspace.shared.open([file], withApplicationAt: editors[index - 1], configuration: .init()) { _, error in
                                if let error { Task { @MainActor in setup.launchError = error.localizedDescription } }
                            }
                        }.opacity(0).allowsHitTesting(false).accessibilityHidden(true)
                    }
            }
            if item.source != "Personal" {
                Text("Updates to \(item.source) can replace local edits.")
                    .font(.callout).foregroundStyle(Color.muted)
            }
        }
    }
}
