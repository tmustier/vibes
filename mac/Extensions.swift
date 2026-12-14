import SwiftUI

struct PiExtension: Decodable, Identifiable, Equatable {
    let path, name, source: String
    let feature, packageName, version: String?
    let enabled, replaced: Bool
    let commands, tools: [String]
    var id: String { path }
    var origin: LibrarySource { LibrarySource(source: source) }
    var hasRegistrations: Bool { !commands.isEmpty || !tools.isEmpty }

    var status: String {
        if !enabled { return "Disabled in Pi" }
        if replaced { return "Using a separate installation" }
        return hasRegistrations ? "Loaded" : "Enabled in Pi"
    }

    func matches(_ filter: LibrarySource, _ query: String) -> Bool {
        guard filter == .all || filter == origin else { return false }
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return term.isEmpty || ([name, source, feature ?? "", packageName ?? ""] + commands + tools)
            .contains { $0.localizedCaseInsensitiveContains(term) }
    }
}

extension LibraryData {
    var summary: String {
        guard snapshot != nil else { return "Refresh Extensions to check your setup." }
        let count = extensions.filter { $0.origin == .added }.count
        let prompts = items.filter { $0.loaded == true && $0.origin == .added && $0.prompt }.count
        func label(_ n: Int, _ noun: String) -> String { "\(n) \(noun)" + (n == 1 ? "" : "s") }
        return [label(count, "extension"), label(addedCount - prompts, "skill"), label(prompts, "prompt")].joined(separator: ", ")
    }
}

struct ExtensionBrowser: View {
    @Environment(Setup.self) private var setup

    var body: some View {
        @Bindable var browser = setup.browser
        let source = browser.extensionSource
        let matches = setup.library?.extensions.filter { $0.matches(source, browser.extensionQuery) } ?? []
        let rows = matches.map { item in
            BrowserRow(id: item.id, title: item.name, help: item.source + " · " + item.status,
                       feature: item.feature.flatMap(setup.feature), status: item.enabled,
                       symbol: item.origin == .added ? "person" : nil)
        }
        ResourceBrowser(page: .extensions, sections: rows.isEmpty ? [] : [BrowserSection(title: "Extensions", rows: rows)],
                        query: $browser.extensionQuery, source: $browser.extensionSource) { row, focus in
            if let item = matches.first(where: { $0.id == row.id }) {
                ExtensionDetail(item: item, feature: row.feature, firstControl: focus).id(item.id)
            }
        }
    }
}

private struct ExtensionDetail: View {
    let item: PiExtension
    let feature: Feature?
    let firstControl: FocusState<Bool>.Binding

    var body: some View {
        let metadata = [item.status, item.source, item.packageName, item.version].compactMap { $0 }.joined(separator: " · ")
        DetailPane(title: item.name, feature: feature, metadata: metadata,
                   summary: feature?.description.summary ?? "Ask Pi to change or disable this extension.",
                   switchFocus: firstControl) {
            if !item.commands.isEmpty {
                Text("Commands").sectionTitle()
                ForEach(item.commands, id: \.self) { command in
                    CommandRow(command: command, focus: feature == nil && command == item.commands.first ? firstControl : nil)
                }
            }
            if !item.tools.isEmpty {
                Text("Tools").sectionTitle()
                Text(item.tools.joined(separator: ", ")).font(.body.monospaced()).textSelection(.enabled)
            }
            if !item.hasRegistrations {
                Text("Pi recorded no commands or tools for this extension.").foregroundStyle(Color.muted)
            }
            Rule()
            Text("Source").sectionTitle()
            Text((item.path as NSString).abbreviatingWithTildeInPath)
                .font(.caption.monospaced()).foregroundStyle(Color.muted).textSelection(.enabled)
            let finder = ShowInFinder(file: URL(filePath: item.path))
            if feature == nil && item.commands.isEmpty { finder.focused(firstControl) } else { finder }
            SnapshotLabel()
        }
    }
}
