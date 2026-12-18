import SwiftUI

enum LibraryKind: String, CaseIterable {
    case skills = "Skills", prompts = "Prompts"
}

enum LibrarySource: String, CaseIterable {
    case all = "All", vibes = "Vibes", added = "Added by you"

    init(source: String) { self = source == Self.vibes.rawValue ? .vibes : .added }
}

struct LibraryLink {
    let id = UUID()
    let kind: LibraryKind
    let name: String?
}

struct LibraryItem: Decodable, Identifiable, Equatable {
    let name, description, source: String
    let path, feature, hint, example: String?
    let loaded, inContext: Bool?

    var id: String { feature.map { "bundle:" + $0 } ?? name }
    var origin: LibrarySource { LibrarySource(source: source) }
    var prompt: Bool { name.hasPrefix("/") }
    var command: String { prompt ? name : "/skill:" + name }
    var file: URL? { path.map { URL(filePath: $0) } }

    var status: String {
        switch loaded {
        case .some(true): "Loaded"
        case .some(false): "Not loaded"
        case .none: "Not checked"
        }
    }
    var usage: String {
        if prompt { return "Paste the command into Pi to use this prompt template." }
        if inContext == false { return "Call this skill by name. Pi doesn’t see its description automatically." }
        return "Pi can pick this skill for a matching task. To ask for it directly, put this command before your request."
    }

    var bundledExample: String? {
        guard origin == .vibes else { return nil }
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

struct LibraryData: Decodable, Equatable {
    let snapshot: String?
    let items: [LibraryItem]
    let extensions: [PiExtension]
    var context: [StartupSection]?

    var addedCount: Int { items.filter { $0.loaded == true && $0.origin == .added }.count }

    func results(_ search: String, source: LibrarySource = .all) -> [LibraryItem] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return items.filter { item in
            guard source == .all || item.origin == source else { return false }
            return query.isEmpty || [item.command, item.description, item.source].contains { $0.localizedCaseInsensitiveContains(query) }
        }
    }

    func target(_ link: LibraryLink) -> String? {
        let group = items.filter { $0.prompt == (link.kind == .prompts) }
        return group.first { $0.name == link.name && $0.loaded != false }?.id ?? group.first?.id
    }
}

extension Installation {
    func library() async throws -> LibraryData {
        try await bridge("library", [root.path])
    }
}

struct ShowInFinder: View {
    let file: URL
    var body: some View {
        Button { NSWorkspace.shared.activateFileViewerSelecting([file]) } label: {
            Label("Show in Finder", systemImage: "folder")
        }.buttonStyle(KeyButton())
    }
}

struct SnapshotLabel: View {
    @Environment(Setup.self) private var setup
    var body: some View {
        Text(setup.library?.snapshot.map { "Global startup · " + $0 } ?? "Refresh to check global startup.")
            .font(.callout).foregroundStyle(Color.muted).help("Project settings aren’t included.")
    }
}

struct ResourceBrowser<Detail: View>: View {
    let page: Page
    let sections: [BrowserSection]
    @Binding var query: String
    @Binding var source: LibrarySource
    @FocusState private var list: Bool
    @FocusState private var detailFocus: Bool
    var escape: (() -> Bool)?
    @ViewBuilder let detail: (BrowserRow, FocusState<Bool>.Binding) -> Detail

    var body: some View {
        BrowserPage(page: page, sections: sections, query: $query, list: $list,
                    filter: (source == .all ? nil : source.rawValue, { source = .all }), horizontal: { _, back in
                        source = LibrarySource.allCases.moving(from: source, backwards: back) ?? source
                    }, escape: escape, activate: { _ in detailFocus = true }) {
            Picker("Source", selection: $source) {
                ForEach(LibrarySource.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }.pickerStyle(.inline)
        } detail: { row in detail(row, $detailFocus) }
    }
}

struct ResourceLibrary: View {
    @Environment(Setup.self) private var setup
    let link: LibraryLink?

    var body: some View {
        @Bindable var browser = setup.browser
        let matches = setup.library?.results(browser.libraryQuery, source: browser.librarySource) ?? []
        var groups = LibraryKind.allCases.compactMap { kind -> BrowserSection? in
            let rows = matches.filter { $0.prompt == (kind == .prompts) }.map { item in
                BrowserRow(id: item.id, title: item.name, help: item.description,
                           feature: item.feature.flatMap(setup.feature), status: item.loaded,
                           symbol: item.origin == .added ? "person" : nil)
            }
            return rows.isEmpty ? nil : BrowserSection(title: kind.rawValue, rows: rows)
        }
        let query = browser.libraryQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        if browser.librarySource != .added, let sharing = setup.feature("agent-skills"),
           query.isEmpty || "Share skills \(sharing.id) \(sharing.description.title) \(sharing.description.summary)".localizedCaseInsensitiveContains(query) {
            let row = BrowserRow(id: "sharing:agent-skills", title: sharing.description.title, help: sharing.description.summary, feature: sharing)
            groups.append(BrowserSection(title: "Sharing", rows: [row]))
        }
        return ResourceBrowser(page: .skills, sections: groups, query: $browser.libraryQuery,
                               source: $browser.librarySource, escape: {
            guard link != nil else { return false }
            browser.backToStartup()
            return true
        }) { row, focus in
            if let item = matches.first(where: { $0.id == row.id }) {
                LibraryDetail(item: item, feature: row.feature, firstControl: focus).id(item.id)
            } else if let sharing = row.feature {
                FeatureDetail(item: sharing, detailFocused: focus)
            }
        }
        .onChange(of: setup.library == nil ? nil : link?.id, initial: true) {
            guard let link, let data = setup.library else { return }
            browser.follow(link, in: data)
        }
    }
}

private struct LibraryDetail: View {
    @Environment(Setup.self) private var setup
    let item: LibraryItem
    let feature: Feature?
    let firstControl: FocusState<Bool>.Binding
    @State private var confirmInstall = false

    var body: some View {
        let info = feature.flatMap(setup.guide)
        let metadata = [item.status, item.prompt ? "Prompt template" : "Skill", item.source].joined(separator: " · ")
        DetailPane(title: item.name, feature: feature, metadata: metadata,
                   summary: item.description.isEmpty ? feature?.description.summary ?? "Description unavailable." : item.description,
                   switchFocus: firstControl) {
            if let feature, let loaded = item.loaded, feature.enabled != loaded {
                Text("The switch is \(feature.enabled ? "on" : "off"). Run /reload in Pi. Refresh to check startup.")
                    .font(.callout).foregroundStyle(Color.action)
            }
            if let sample = item.example ?? info?.prompt ?? item.bundledExample {
                ExamplePanel { Label(sample, systemImage: "text.bubble").textSelection(.enabled) }
            }
            Text("How to use it").sectionTitle()
            Text(item.usage).foregroundStyle(Color.bodyText)
            CommandRow(command: item.command, hint: item.hint, focus: feature == nil ? firstControl : nil)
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
            Text("Source").sectionTitle()
            if let file = item.file {
                LibrarySourceFile(file: file, source: item.source)
            } else {
                Text("The Markdown file is no longer available.").foregroundStyle(Color.muted)
            }
            SnapshotLabel()
        }
        .alert("Install tmux in Terminal?", isPresented: $confirmInstall) {
            Button("Cancel", role: .cancel) {}
            Button("Install") { setup.open("Tmux") }
        }
    }
}

private struct LibrarySourceFile: View {
    @Environment(Setup.self) private var setup
    let file: URL
    let source: String
    @FocusState private var instructionsFocused: Bool
    @FocusState private var finderFocused: Bool
    @State private var editorMenu = KeyPopup.Popup(frame: .zero, pullsDown: true)
    @State private var editors: [URL] = []
    @State private var expanded = false
    @State private var markdown: String?

    var body: some View {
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
                ShowInFinder(file: file).focused($finderFocused)
                    .onKeyPress(keys: [.tab, "\u{19}"]) { key in
                        guard expanded, key.modifiers == .shift else { return .ignored }
                        instructionsFocused = true
                        return .handled
                    }
                Button { editorMenu.performClick(nil) } label: { Label("Open in editor", systemImage: "pencil") }
                    .buttonStyle(KeyButton()).disabled(editors.isEmpty)
                    .task(id: file) {
                        let apps = await Task.detached {
                            LSCopyApplicationURLsForURL(file as CFURL, .editor)?.takeRetainedValue() as? [URL] ?? []
                        }.value
                        if !Task.isCancelled { editors = apps }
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
            if source != "Personal" {
                Text("Updates to \(source) can replace local edits.")
                    .font(.callout).foregroundStyle(Color.muted)
            }
        }
    }
}
