import SwiftUI

extension InstructionChange {
    // Count Markdown lines, not screen rows. A final newline terminates the last line.
    private func lines(_ text: String) -> Int {
        let breaks = text.reduce(0) { $0 + ($1.isNewline ? 1 : 0) }
        return breaks + (text.last?.isNewline == false ? 1 : 0)
    }

    var restoreLabel: String {
        let from = lines(current), to = lines(original)
        func count(_ n: Int) -> String { n == 1 ? "1 line" : "\(n) lines" }
        if to == 0 { return "Remove \(count(from))" }
        if from == 0 || from == to { return "Restore \(count(to))" }
        return "Replace \(count(from)) with \(count(to))"
    }
}

// Preview and apply the very same changes, even when several removals share an offset.
struct InstructionRestore: Identifiable {
    let id = UUID()
    let draftText: String
    let changes: [InstructionChange]
    enum Scope { case changes, selection, template }
    let scope: Scope

    var action: String {
        if scope == .template { return "Restore entire template" }
        if scope == .selection { return "Restore selection" }
        if changes.count == 1 { return changes[0].restoreLabel }
        return "Restore \(changes.count) changes"
    }
}

struct InstructionRestorePreview: View {
    let plan: InstructionRestore
    let apply: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(plan.scope == .template ? "Restore the entire Vibes template?" : "Review changes to your draft")
                .font(.title2.weight(.semibold)).foregroundStyle(Color.heading)
            Text(plan.scope == .selection
                 ? "Only the selected text will change. Your file won’t change until you save."
                 : "This affects every line shown below, not just the highlighted words. Your file won’t change until you save.")
                .fixedSize(horizontal: false, vertical: true)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    ForEach(plan.changes.indices, id: \.self) { index in
                        let change = plan.changes[index]
                        VStack(alignment: .leading, spacing: 8) {
                            Text(change.title).sectionTitle()
                            if !change.current.isEmpty {
                                passage("Remove from your draft", text: change.current, color: .removed)
                            }
                            if !change.original.isEmpty {
                                passage("Insert from the Vibes template", text: change.original, color: .ready)
                            }
                        }
                    }
                }.padding(12).frame(maxWidth: .infinity, alignment: .leading)
            }.panel()
            HStack {
                Text("⌘Z undoes the restore.").font(.callout).foregroundStyle(Color.muted)
                Spacer()
                Button("Cancel") { dismiss() }.buttonStyle(KeyButton()).keyboardShortcut(.cancelAction)
                Button(plan.action) { apply() }.buttonStyle(KeyButton()).buttonStyle(ActionButton(primary: true))
            }
        }.foregroundStyle(Color.bodyText).padding(20).frame(width: 580, height: 480).background(Color.pane)
    }

    private func passage(_ label: String, text: String, color: Color) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.callout.weight(.semibold)).foregroundStyle(color)
            Text(verbatim: text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }.padding(10).frame(maxWidth: .infinity, alignment: .leading)
            .background(color.opacity(0.08), in: .rect(cornerRadius: 6))
    }
}
