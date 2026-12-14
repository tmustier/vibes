import SwiftUI

enum InstructionMode {
    case personal, delegation, approvals

    var title: String {
        switch self {
        case .personal: "Personal instructions"
        case .delegation: "Delegation"
        case .approvals: "Approvals"
        }
    }

    var topics: [String] {
        switch self {
        case .delegation: ["delegat", "subagent", "sub-agent"]
        case .approvals: ["approv", "outbound communication", "authority", "permission"]
        default: []
        }
    }
}

struct InstructionFile: Hashable {
    let url: URL
    let scope: String

    static func personal(_ directory: URL) -> Self {
        Self(url: preferred(in: directory), scope: "Personal · all projects")
    }

    static func preferred(in directory: URL) -> URL {
        active(in: directory) ?? directory.appending(path: "AGENTS.md")
    }

    // Pi takes the first matching file per directory, not every Markdown file.
    private static func active(in directory: URL) -> URL? {
        ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"]
            .map { directory.appending(path: $0) }.first { url in
                let target = url.resolvingSymlinksInPath()
                return (try? target.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
                    && FileManager.default.isReadableFile(atPath: target.path)
            }
    }

    // A nested Git worktree's own instructions shadow the same name in the main checkout.
    private static func shadowedFile(in worktree: URL, file: URL) -> String? {
        func line(_ url: URL) -> String? {
            guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return nil }
            return try? String(contentsOf: url, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard let link = line(worktree.appending(path: ".git")), link.hasPrefix("gitdir: ") else { return nil }
        let base = URL(filePath: worktree.path, directoryHint: .isDirectory)
        let git = URL(filePath: String(link.dropFirst(8)), directoryHint: .isDirectory, relativeTo: base)
        guard FileManager.default.fileExists(atPath: git.appending(path: "HEAD").path),
              let common = line(git.appending(path: "commondir")) else { return nil }
        let shared = URL(filePath: common, directoryHint: .isDirectory, relativeTo: git).standardizedFileURL
        guard shared.lastPathComponent == ".git" else { return nil }
        return shared.deletingLastPathComponent().appending(path: file.lastPathComponent).path
    }

    static func project(_ folder: URL, directory: URL) -> [Self] {
        let personal = personal(directory)
        var files = [personal]
        var seen = Set([personal.url.resolvingSymlinksInPath()])
        var current = folder
        var foundGit = false
        var shadowed: String?
        while true {
            let local = current.path == folder.path
            let existing = active(in: current)
            if !foundGit && FileManager.default.fileExists(atPath: current.appending(path: ".git").path) {
                foundGit = true
                if let existing { shadowed = shadowedFile(in: current, file: existing) }
            }
            let file = existing ?? (local ? folder.appending(path: "AGENTS.md") : nil)
            if let file, file.path != shadowed, seen.insert(file.resolvingSymlinksInPath()).inserted {
                let scope = local ? "Selected folder" : "Parent folder"
                files.insert(Self(url: file, scope: scope), at: 1)
            }
            if current.path == "/" { break }
            current.deleteLastPathComponent()
        }
        return files
    }
}

@MainActor @Observable final class InstructionDraft {
    struct Heading {
        let title: String
        let start: Int // NSTextView and NSString use UTF-16 offsets.
        let length: Int
        let level: Int
    }

    let file: InstructionFile
    let target: URL
    private var original: Data?
    let template: String?
    private(set) var diff: InstructionDiff?
    var restoreHint: String?
    var restorePreview: InstructionRestore?
    private(set) var saved = false
    var text: String {
        didSet {
            saved = false
            headings = Self.outline(text)
            diff = template.map { InstructionDiff(template: $0, text: text) }
        }
    }
    private(set) var headings: [Heading]
    var caret = 0
    var selectionLength = 0
    var current: Heading? { headings.last { $0.start <= caret } }
    var missing: Bool { original == nil }
    var changed: Bool { !text.utf8.elementsEqual(original ?? Data()) }

    init(_ file: InstructionFile, template: String? = nil) throws {
        self.template = template
        self.file = file
        target = file.url.resolvingSymlinksInPath()
        let original = try Self.read(file.url)
        self.original = original
        guard let markdown = String(data: original ?? Data(), encoding: .utf8) else {
            throw CocoaError(.fileReadInapplicableStringEncoding)
        }
        text = markdown
        headings = Self.outline(markdown)
        diff = template.map { InstructionDiff(template: $0, text: markdown) }
    }

    private static func read(_ url: URL) throws -> Data? {
        let manager = FileManager.default
        do {
            _ = try manager.attributesOfItem(atPath: url.path)
        } catch CocoaError.fileReadNoSuchFile { return nil }
        let target = url.resolvingSymlinksInPath()
        guard try target.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
            throw Installation.Failure(message: "This path does not point to a regular file. Check the file or link before editing.")
        }
        return try Data(contentsOf: target)
    }

    func save() throws {
        let directory = file.url.deletingLastPathComponent()
        guard InstructionFile.preferred(in: directory).path == file.url.path,
              file.url.resolvingSymlinksInPath() == target, try Self.read(file.url) == original else {
            throw Installation.Failure(message: "This file changed on disk. Copy your edits, then reload to see the latest version.")
        }
        if missing {
            try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
        }
        let data = Data(text.utf8)
        try data.write(to: target, options: missing ? .withoutOverwriting : .atomic)
        original = data
        saved = true
    }

    static func outline(_ text: String) -> [Heading] {
        var result: [Heading] = []
        var fence = ""
        for line in text.split(whereSeparator: \.isNewline) {
            let content = line.drop(while: { $0 == " " })
            guard line.distance(from: line.startIndex, to: content.startIndex) <= 3,
                  let first = content.first, first == "#" || first == "`" || first == "~" else { continue }
            let marker = content.prefix(while: { $0 == first })
            let rest = content.dropFirst(marker.count)
            if !fence.isEmpty {
                if marker.hasPrefix(fence), rest.allSatisfy(\.isWhitespace) { fence = "" }
            } else if (first == "`" || first == "~"), marker.count >= 3 {
                fence = String(marker)
            } else if first == "#", marker.count <= 6, rest.first?.isWhitespace == true {
                let title = rest.trimmingCharacters(in: .whitespaces)
                if !title.isEmpty {
                    result.append(Heading(title: title, start: line.startIndex.utf16Offset(in: text),
                                          length: line.utf16.count, level: marker.count))
                }
            }
        }
        return result
    }

    func heading(for mode: InstructionMode) -> Heading? {
        for topic in mode.topics {
            if let match = headings.first(where: { $0.title.localizedCaseInsensitiveContains(topic) }) { return match }
        }
        return nil
    }

    func matches(_ query: String) -> [NSRange] {
        guard !query.isEmpty else { return [] }
        let source = text as NSString
        var ranges: [NSRange] = []
        var start = 0
        while start < source.length {
            let range = source.range(of: query, options: .caseInsensitive, range: NSRange(start..<source.length))
            guard range.location != NSNotFound, range.length > 0 else { break }
            ranges.append(range)
            start = NSMaxRange(range)
        }
        return ranges
    }

    func sectionSuffix(_ title: String) -> String {
        let newline = text.contains("\r\n") ? "\r\n" : "\n"
        var suffix = ""
        if !text.isEmpty && !text.hasSuffix(newline + newline) {
            suffix = text.hasSuffix(newline) ? newline : newline + newline
        }
        return suffix + "## " + title + newline + newline
    }
}

@MainActor @Observable final class InstructionWorkspace {
    private let directory: URL
    private let defaults: UserDefaults
    private var recentKey: String { "InstructionFolders:" + directory.path }
    private(set) var recent: [URL] = []
    private(set) var folder: URL?
    private(set) var files: [InstructionFile]
    private(set) var selected: InstructionFile
    private(set) var draft: InstructionDraft?
    private(set) var mode: InstructionMode = .personal
    var problem: String?

    init(directory: URL, defaults: UserDefaults = .standard) {
        self.directory = directory
        self.defaults = defaults
        let personal = InstructionFile.personal(directory)
        selected = personal
        files = [personal]
        recent = (defaults.stringArray(forKey: recentKey) ?? []).map { URL(filePath: $0, directoryHint: .isDirectory) }
        open(.personal)
    }

    func open(_ mode: InstructionMode) {
        guard draft?.changed != true else { return }
        updateFiles()
        load(files[0], mode: mode)
    }

    func choose(_ url: URL) {
        guard (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else {
            problem = "Cannot open \(url.path). Choose a project folder again."
            return
        }
        folder = url
        recent.removeAll { $0.path == url.path }
        recent.insert(url, at: 0)
        // agent-default (not a user rule): 2026-12-13
        recent = Array(recent.prefix(5))
        defaults.set(recent.map(\.path), forKey: recentKey)
        updateFiles()
        load(files.last!)
    }

    private func updateFiles() {
        files = folder.map { InstructionFile.project($0, directory: directory) } ?? [.personal(directory)]
    }

    func refresh() {
        guard draft?.changed != true else { return }
        reload(keepingSelection: true)
    }

    func reload(keepingSelection: Bool = false) {
        updateFiles()
        let parent = selected.url.deletingLastPathComponent().path
        let file = files.first { $0.url.deletingLastPathComponent().path == parent } ?? files.last!
        load(file, mode: mode, keepingSelection: keepingSelection)
    }

    func load(_ file: InstructionFile, mode: InstructionMode = .personal, keepingSelection: Bool = false) {
        selected = file
        self.mode = mode
        problem = nil
        do {
            let url = Installation(directory: directory).root.appending(path: "AGENTS.template.md")
            let template = file == files.first ? try? String(contentsOf: url, encoding: .utf8) : nil
            let next = try InstructionDraft(file, template: template)
            if keepingSelection, let draft, file == draft.file, next.target == draft.target, next.template == draft.template,
               next.missing == draft.missing, next.text.utf8.elementsEqual(draft.text.utf8) { return }
            draft = next
        } catch {
            draft = nil
            problem = error.localizedDescription
        }
    }
}

struct InstructionEditor: View {
    @Environment(Setup.self) private var setup

    var body: some View {
        let workspace = setup.instructions
        Group {
            if let draft = workspace.draft {
                InstructionDocument(draft: draft).id(ObjectIdentifier(draft))
            } else {
                HStack(alignment: .top, spacing: 14) {
                    InstructionFiles().frame(width: 178)
                    VStack(alignment: .leading) {
                        Text(workspace.selected.url.path).textSelection(.enabled)
                        if let problem = workspace.problem { Text(problem).textSelection(.enabled) }
                        Button("Retry") { workspace.reload() }.buttonStyle(KeyButton())
                    }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }
        }.foregroundStyle(Color.bodyText)
    }
}

private struct InstructionFiles: View {
    @Environment(Setup.self) private var setup
    @State private var choosing = false
    private var workspace: InstructionWorkspace { setup.instructions }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            fileRow(workspace.files[0], personal: true)
            Button { choosing = true } label: {
                Label("Choose project…", systemImage: "folder.badge.plus")
                    .frame(maxWidth: .infinity, alignment: .leading).padding(6).contentShape(Rectangle())
            }.buttonStyle(KeyButton()).buttonStyle(.plain).foregroundStyle(Color.action)
            if !workspace.recent.isEmpty {
                Menu {
                    ForEach(workspace.recent, id: \.path) { url in
                        Button(url.path) { choose(url) }
                    }
                } label: {
                    Text(workspace.folder?.lastPathComponent ?? "Recent folders").lineLimit(1).truncationMode(.middle)
                }.help(workspace.folder?.path ?? "Recent folders")
            }
            if workspace.files.count > 1 {
                ScrollView {
                    VStack(spacing: 2) {
                        ForEach(workspace.files.dropFirst(), id: \.url) { file in
                            fileRow(file, personal: false).id(file.url)
                        }
                    }
                }.frame(height: min(90, CGFloat(workspace.files.count - 1) * 30))
                    .followSelection(workspace.selected.url)
            }
        }.fileImporter(isPresented: $choosing, allowedContentTypes: [.folder]) { result in
            do { choose(try result.get()) }
            catch { workspace.problem = error.localizedDescription }
        }
    }

    private func choose(_ url: URL) {
        if setup.drafts.mayLeave() { workspace.choose(url) }
    }

    private func fileRow(_ file: InstructionFile, personal: Bool) -> some View {
        let selected = workspace.selected == file
        let parent = file.url.deletingLastPathComponent().lastPathComponent
        return Button {
            guard setup.drafts.mayLeave() else { return }
            if personal { workspace.open(.personal) } else { workspace.load(file) }
        } label: {
            Label(personal ? "Personal instructions" : "\(parent)/\(file.url.lastPathComponent)", systemImage: personal ? "person" : "doc.text")
                .lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 6).frame(height: 28).selectionFill(selected).contentShape(Rectangle())
        }.buttonStyle(KeyButton()).buttonStyle(.plain).foregroundStyle(selected ? Color.action : Color.heading)
            .help("\(file.scope) · \(file.url.path)").accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct InstructionDocument: View {
    @Environment(Setup.self) private var setup
    let draft: InstructionDraft
    @State private var scroll = InstructionTextView.scrollableTextView()
    @State private var showingDifferences = false
    @State private var query = ""
    @State private var match = 0
    @State private var title = ""
    @State private var adding = false
    @State private var didPosition = false
    @FocusState private var searching: Bool
    @FocusState private var naming: Bool
    private var workspace: InstructionWorkspace { setup.instructions }
    private var editor: InstructionTextView? { scroll.documentView as? InstructionTextView }

    var body: some View {
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                InstructionFiles()
                Rule()
                InstructionOutline(draft: draft, showing: $showingDifferences, jump: jump, reveal: reveal, restore: restore)
                Button { beginAdding("") } label: { Label("Add section", systemImage: "plus") }
                    .buttonStyle(KeyButton())
            }.frame(width: 178)
            Color.edge.frame(width: 1)
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    SearchInput(title: "Find in instructions", query: $query, focus: $searching)
                        .onSubmit { find(match + 1) }
                    if !query.isEmpty { results }
                    Button("Ask Pi…") {
                        guard setup.drafts.mayLeave() else { return }
                        setup.askPi(file: workspace.selected.url, heading: workspace.draft?.current?.title)
                    }.buttonStyle(KeyButton()).fixedSize()
                    Button("Save") { _ = workspace.save(setup) }.buttonStyle(KeyButton()).buttonStyle(ActionButton(primary: true))
                        .keyboardShortcut("s").disabled(!draft.changed)
                }
                if adding { addSection }
                InstructionText(scroll: scroll, draft: draft, setup: setup)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).padding(3).panel()
                if let problem = workspace.problem {
                    HStack {
                        Text(problem).font(.callout).textSelection(.enabled)
                        Spacer()
                        Button("Reload") { if setup.drafts.mayLeave() { workspace.refresh() } }.buttonStyle(KeyButton())
                    }
                }
                footer
            }
        }
        .sheet(item: Bindable(draft).restorePreview) { plan in
            InstructionRestorePreview(plan: plan) { editor?.apply(plan) }
        }
        .onReceive(setup.browser.findRequests(for: .mainAgent)) { _ in searching = true }
        .onChange(of: query) { find(0) }
        .onChange(of: showingDifferences) {
            editor?.display(draft, showing: showingDifferences)
        }
        .onKeyPress(.escape) {
            if naming { adding = false }
            else if searching || !query.isEmpty { query = ""; searching = false }
            else if showingDifferences { showingDifferences = false }
            else { return .ignored }
            return .handled
        }
        .task {
            guard !didPosition else { return }
            didPosition = true
            if let heading = draft.heading(for: workspace.mode) {
                jump(to: heading.start)
            } else if !workspace.mode.topics.isEmpty {
                beginAdding(workspace.mode.title)
            }
        }
    }

    private func reveal(_ index: Int) {
        guard let editor, let diff = draft.diff else { return }
        showingDifferences = true
        editor.display(draft, showing: true)
        jump(to: diff.changes[index].range.location)
        editor.reveal(index)
    }

    private func restore(_ indices: [Int], scope: InstructionRestore.Scope) {
        editor?.requestRestore(indices, scope: scope)
    }

    private var footer: some View {
        HStack {
            let range = NSRange(location: draft.caret, length: draft.selectionLength)
            if showingDifferences, let selection = draft.diff?.selectedChange(range) {
                Button("Restore selection…") {
                    draft.restorePreview = InstructionRestore(draftText: draft.text, changes: [selection], scope: .selection)
                }.buttonStyle(KeyButton()).buttonStyle(.plain).foregroundStyle(Color.action).fixedSize()
            } else if let hint = draft.restoreHint {
                Label(hint, systemImage: "arrow.uturn.backward.circle.fill").foregroundStyle(Color.action)
                    .fontWeight(.medium)
            } else {
                let linked = draft.file.url.path != draft.target.path
                Text(draft.file.url.path).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                    .help(draft.file.scope + " · " + draft.file.url.path)
                if linked { Image(systemName: "link").help("Edits the linked file at \(draft.target.path)") }
                if !draft.missing {
                    Button {
                        if setup.drafts.mayLeave(), !NSWorkspace.shared.open(draft.file.url) {
                            workspace.problem = "Could not open this file."
                        }
                    } label: { Image(systemName: "arrow.up.right.square") }
                        .buttonStyle(KeyButton()).buttonStyle(.plain).help("Open file").accessibilityLabel("Open file")
                }
            }
            Spacer(minLength: 0)
            if draft.changed { Text("Unsaved changes").fixedSize() }
            else if draft.saved { Label("Saved. Run /reload in Pi.", systemImage: "checkmark").foregroundStyle(Color.ready).fixedSize() }
            else if draft.missing { Text("New file").fixedSize() }
        }.font(.callout).foregroundStyle(Color.muted)
    }

    private var results: some View {
        let count = draft.matches(query).count
        return HStack(spacing: 6) {
            Text(count == 0 ? "No matches" : "\(min(match + 1, count))/\(count)").font(.callout).monospacedDigit()
            Button { find(match - 1) } label: { Image(systemName: "chevron.up") }.accessibilityLabel("Previous match")
            Button { find(match + 1) } label: { Image(systemName: "chevron.down") }.accessibilityLabel("Next match")
        }.fixedSize().buttonStyle(KeyButton()).buttonStyle(.plain).disabled(count == 0)
    }

    private func find(_ index: Int) {
        let matches = draft.matches(query)
        guard !matches.isEmpty else { match = 0; return }
        match = (index + matches.count) % matches.count
        editor?.setSelectedRange(matches[match])
        editor?.scrollRangeToVisible(matches[match])
    }

    private func jump(to offset: Int) {
        guard let editor else { return }
        editor.window?.makeFirstResponder(editor)
        editor.setSelectedRange(NSRange(location: offset, length: 0))
        editor.scrollRangeToVisible(editor.selectedRange())
        if offset < editor.string.utf16.count, let layout = editor.layoutManager, let container = editor.textContainer {
            layout.ensureLayout(for: container)
            editor.sizeToFit()
            let glyph = layout.glyphIndexForCharacter(at: offset)
            let line = layout.lineFragmentUsedRect(forGlyphAt: glyph, effectiveRange: nil)
            editor.scroll(NSPoint(x: 0, y: line.minY + editor.textContainerOrigin.y - 8))
        }
    }

    private func beginAdding(_ suggestion: String) {
        title = suggestion
        adding = true
        naming = true
    }

    private var addSection: some View {
        HStack {
            Text("New section:")
            TextField("Section heading", text: $title).focused($naming).onSubmit(add)
            Button("Cancel") { adding = false }.buttonStyle(KeyButton())
            Button("Add", action: add).buttonStyle(KeyButton()).disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    private func add() {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, let editor else { return }
        adding = false
        editor.window?.makeFirstResponder(editor)
        editor.setSelectedRange(NSRange(location: draft.text.utf16.count, length: 0))
        editor.insertText(draft.sectionSuffix(name), replacementRange: editor.selectedRange())
        editor.scrollRangeToVisible(editor.selectedRange())
    }
}

private extension InstructionWorkspace {
    func save(_ setup: Setup) -> Bool {
        guard let draft else { return false }
        do {
            try draft.save()
            problem = nil
            setup.startup.invalidate()
            setup.drafts.clear()
            return true
        } catch {
            problem = error.localizedDescription
            return false
        }
    }

    func edit(_ text: String, setup: Setup) {
        guard let draft else { return }
        let wasChanged = draft.changed
        draft.text = text
        guard wasChanged != draft.changed else { return }
        if draft.changed {
            setup.drafts.register(draft.file.url.lastPathComponent, save: { [weak setup] in
                guard let setup else { return false }
                return setup.instructions.save(setup)
            }, discard: { [weak setup] in
                setup?.instructions.reload()
                setup?.drafts.clear()
            })
        } else {
            setup.drafts.clear()
        }
    }
}

// NSTextView owns the full document, selection and undo stack for the lifetime of a draft.
private struct InstructionText: NSViewRepresentable {
    let scroll: NSScrollView
    let draft: InstructionDraft
    let setup: Setup

    @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
        let setup: Setup
        let draft: InstructionDraft
        init(setup: Setup, draft: InstructionDraft) { self.setup = setup; self.draft = draft }

        func textDidChange(_ notification: Notification) {
            guard let text = notification.object as? InstructionTextView, setup.instructions.draft === draft else { return }
            setup.instructions.edit(text.string, setup: setup)
            text.refreshStyles()
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard let text = notification.object as? InstructionTextView else { return }
            if text.selectedRange().length > 0 { text.clearHover() }
            draft.caret = text.selectedRange().location
            draft.selectionLength = text.selectedRange().length
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(setup: setup, draft: draft) }

    func makeNSView(context: Context) -> NSScrollView {
        if let text = scroll.documentView as? InstructionTextView {
            scroll.drawsBackground = false
            text.drawsBackground = false
            text.isRichText = false
            text.allowsUndo = true
            text.isAutomaticQuoteSubstitutionEnabled = false
            text.isAutomaticDashSubstitutionEnabled = false
            text.isAutomaticTextReplacementEnabled = false
            text.isAutomaticSpellingCorrectionEnabled = false
            text.insertionPointColor = NSColor(Color.action)
            text.string = draft.text
            text.setSelectedRange(NSRange(location: 0, length: 0))
            text.display(draft, showing: false)
            text.setAccessibilityLabel("Markdown instructions")
        }
        return scroll
    }

    func updateNSView(_ view: NSScrollView, context: Context) {
        guard let text = view.documentView as? InstructionTextView else { return }
        text.delegate = context.coordinator
    }
}
