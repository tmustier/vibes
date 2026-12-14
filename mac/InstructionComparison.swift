import SwiftUI

struct InstructionOutline: View {
    let draft: InstructionDraft
    @Binding var showing: Bool
    let jump: (Int) -> Void
    let reveal: (Int) -> Void
    let restore: ([Int], InstructionRestore.Scope) -> Void
    @State private var filtered = false
    @State private var selected: Int?

    var body: some View {
        let diff = draft.diff
        let sections = diff?.sections ?? draft.headings.map {
            InstructionSection(title: $0.title, start: $0.start, level: $0.level, indices: [], removed: false)
        }
        let current = sections.firstIndex { section in
            if showing, let selected { return section.indices.contains(selected) }
            return !section.removed && section.start == draft.current?.start
        }
        if let diff {
            Toggle(isOn: $showing) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Show differences")
                    Text("from the Vibes template").font(.caption).foregroundStyle(Color.muted)
                }
            }.toggleStyle(.switch).controlSize(.small)
                .accessibilityLabel("Show differences from the Vibes template")
                .help("Show changes from the installed Vibes template in the document")
            if diff.changes.isEmpty {
                Label("Matches Vibes template", systemImage: "checkmark.circle").foregroundStyle(Color.ready)
            } else if showing {
                navigation(diff)
            }
            Rule()
        }
        Text("Outline").sectionTitle().padding(.leading, 6)
        if diff != nil {
            Toggle("Differences only", isOn: $filtered).toggleStyle(.checkbox).font(.callout).padding(.leading, 6)
        }
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                if sections.isEmpty || (filtered && diff?.changes.isEmpty == true) {
                    Text(filtered ? "No differences" : "No headings yet").foregroundStyle(Color.muted)
                }
                ForEach(sections.indices, id: \.self) { index in
                    let section = sections[index]
                    if !filtered || !section.indices.isEmpty {
                        row(section, selected: current == index).id(index)
                    }
                }
            }
        }.followSelection(current)
            .onChange(of: draft.caret) { clearSelectionIfMoved() }
            .onChange(of: diff?.changes) { selected = nil }
            .onChange(of: showing) { if !showing { selected = nil } }
    }

    private func clearSelectionIfMoved() {
        if let selected, let changes = draft.diff?.changes, changes.indices.contains(selected),
           changes[selected].range.location != draft.caret { self.selected = nil }
    }

    private func select(_ index: Int) {
        reveal(index)
        selected = index
    }

    private func navigation(_ diff: InstructionDiff) -> some View {
        let changes = diff.changes
        let count = changes.count
        let active = selected ?? changes.firstIndex { NSLocationInRange(draft.caret, $0.range) }
        let next = active.map { ($0 + 1) % count } ?? changes.firstIndex { $0.range.location >= draft.caret } ?? 0
        let previous = ((active ?? next) + count - 1) % count
        return HStack(spacing: 4) {
            Button { select(previous) } label: { Image(systemName: "chevron.up").frame(width: 22, height: 22) }
                .accessibilityLabel("Previous difference")
            Text(active.map { "\($0 + 1) of \(count)" } ?? (count == 1 ? "1 change" : "\(count) changes")).monospacedDigit().frame(maxWidth: .infinity)
            Button { select(next) } label: { Image(systemName: "chevron.down").frame(width: 22, height: 22) }
                .accessibilityLabel("Next difference")
            Menu {
                if let active, changes.indices.contains(active) {
                    Button(changes[active].restoreLabel) { restore([active], .changes) }
                }
                if let section = diff.sections.first(where: { section in
                    active.map { section.indices.contains($0) } ?? (!section.removed && section.start == draft.current?.start)
                }), !section.indices.isEmpty {
                    Button("Restore section: \(section.title)") { restore(section.indices, .changes) }
                }
                Button("Restore entire template…") { restore(Array(changes.indices), .template) }
            } label: { Image(systemName: "ellipsis.circle") }.menuStyle(.borderlessButton).fixedSize()
                .accessibilityLabel("Restore options")
        }.buttonStyle(KeyButton()).buttonStyle(.plain).font(.callout)
    }

    private func row(_ section: InstructionSection, selected: Bool) -> some View {
        let changed = !section.indices.isEmpty
        let description = section.removed ? "Only in Vibes template" : changed ? "Differs from Vibes template" : ""
        return Button {
            if let index = section.indices.first,
               section.removed || (showing && draft.diff?.changes[index].range.location == section.start) {
                select(index)
            } else {
                self.selected = nil
                jump(section.start)
            }
        } label: {
            HStack(spacing: 4) {
                Text(section.title).font(.callout).lineLimit(2).strikethrough(section.removed)
                    .padding(.leading, CGFloat(max(0, section.level - 1)) * 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if changed {
                    Circle().fill(section.removed ? Color.red : Color.action).frame(width: 6, height: 6)
                }
            }.padding(6).selectionFill(selected).contentShape(Rectangle())
        }.buttonStyle(KeyButton()).buttonStyle(.plain).help(changed ? "\(section.title) · \(description)" : section.title)
            .foregroundStyle(selected ? Color.action : Color.bodyText)
            .accessibilityValue(description).accessibilityAddTraits(selected ? .isSelected : [])
    }
}

// The backing string is always the draft. Reserve layout space for template lines and
// paint them there, so editing, copying, searching and undo use real Markdown offsets.
final class InstructionTextView: NSTextView {
    private weak var draft: InstructionDraft?
    private var showing = false
    private var top: CGFloat = 0
    private var tracking: NSTrackingArea?
    private var blocks: [Block] = []
    private struct Block {
        let deleted: NSAttributedString
        let before: NSRect
        let after: NSRect
        var bounds: NSRect { before.isEmpty ? after : after.isEmpty ? before : before.union(after) }
    }

    private lazy var revert: NSButton = {
        let button = NSButton(image: NSImage(systemSymbolName: "arrow.uturn.backward.circle.fill", accessibilityDescription: "Restore change")!,
                              target: self, action: #selector(restoreHovered))
        button.isBordered = false
        button.contentTintColor = NSColor(Color.action)
        button.isHidden = true
        addSubview(button)
        return button
    }()

    override var textContainerOrigin: NSPoint { NSPoint(x: super.textContainerOrigin.x, y: 8 + top) }

    func display(_ draft: InstructionDraft, showing: Bool) {
        guard self.draft !== draft || self.showing != showing else { return }
        let wasAtTop = visibleRect.minY <= 8
        let anchor = wasAtTop ? 0 : characterIndexForInsertion(at: NSPoint(x: textContainerOrigin.x, y: visibleRect.minY + 1))
        self.draft = draft
        self.showing = showing
        refreshStyles()
        if wasAtTop { scroll(NSPoint.zero) }
        else if showing, let index = draft.diff?.changes.firstIndex(where: { $0.range.location == anchor }) {
            reveal(index)
        } else if anchor < string.utf16.count { scroll(NSPoint(x: 0, y: line(at: anchor).minY)) }
    }

    override func setFrameSize(_ size: NSSize) {
        let resized = size.width != frame.width
        super.setFrameSize(size)
        if resized && showing { refreshStyles() }
    }

    private func line(at character: Int) -> NSRect {
        guard let layoutManager else { return .zero }
        let glyph = layoutManager.glyphIndexForCharacter(at: character)
        return layoutManager.lineFragmentUsedRect(forGlyphAt: glyph, effectiveRange: nil)
            .offsetBy(dx: 0, dy: textContainerOrigin.y)
    }

    func refreshStyles() {
        guard let draft, !hasMarkedText(), let storage = textStorage, let layoutManager, let textContainer else { return }
        clearHover()
        blocks = []
        let changes = showing ? draft.diff?.changes ?? [] : []
        let inset: CGFloat = changes.isEmpty ? 6 : 21
        let width = max(1, bounds.width - 2 * (inset + textContainer.lineFragmentPadding))
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = 4
        let body: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 14),
            .foregroundColor: NSColor(Color.heading), .paragraphStyle: paragraph]
        storage.beginEditing()
        storage.setAttributes(body, range: NSRange(0..<storage.length))
        for heading in draft.headings {
            let font = NSFont.systemFont(ofSize: heading.level == 1 ? 17 : 15, weight: .semibold)
            storage.addAttribute(.font, value: font, range: NSRange(location: heading.start, length: heading.length))
        }
        var space: [Int: CGFloat] = [:]
        let deletions = changes.map { change in
            let old = markWords(change, in: storage, attributes: body, width: width)
            space[change.range.location, default: 0] += old.height
            return old
        }
        // TextKit ignores paragraph spacing before the first paragraph and after EOF.
        top = space[0] ?? 0
        let bottom = storage.length == 0 ? 0 : space[storage.length] ?? 0
        textContainerInset = NSSize(width: inset, height: 8 + (top + bottom) / 2)
        for (offset, height) in space where height > 0 && offset > 0 && offset < storage.length {
            let style = NSMutableParagraphStyle()
            style.lineSpacing = paragraph.lineSpacing
            style.paragraphSpacingBefore = height
            storage.addAttribute(.paragraphStyle, value: style, range: (string as NSString).paragraphRange(for: NSRange(location: offset, length: 0)))
        }
        storage.endEditing()
        typingAttributes = body
        layoutManager.ensureLayout(for: textContainer)
        sizeToFit()
        for (index, change) in changes.enumerated() {
            let start = change.range.location
            let y: CGFloat
            if storage.length == 0 { y = textContainerOrigin.y }
            else if start == storage.length { y = line(at: start - 1).maxY + bottom }
            else { y = line(at: start).minY }
            let (deleted, height) = deletions[index]
            let red = NSRect(x: 0, y: y - (space[start] ?? 0), width: bounds.width, height: height)
            space[start, default: 0] -= height
            let end = change.range.length == 0 ? y : line(at: NSMaxRange(change.range) - 1).maxY
            let green = NSRect(x: 0, y: y, width: bounds.width, height: end - y)
            blocks.append(Block(deleted: deleted, before: red, after: green))
        }
        needsDisplay = true
    }

    private func markWords(_ change: InstructionChange, in storage: NSTextStorage,
                           attributes: [NSAttributedString.Key: Any], width: CGFloat) -> (text: NSAttributedString, height: CGFloat) {
        let words = InstructionDiff.changedWords(change)
        for word in words.current {
            var range = NSRange(word.startIndex..<word.endIndex, in: change.current)
            range.location += change.range.location
            storage.addAttribute(.backgroundColor, value: NSColor.systemGreen.withAlphaComponent(0.23), range: range)
        }
        let old = NSMutableAttributedString(string: change.original, attributes: attributes)
        guard old.length > 0 else { return (old, 0) }
        old.addAttributes([.foregroundColor: NSColor(Color.removed), .strikethroughStyle: NSUnderlineStyle.single.rawValue],
                          range: NSRange(0..<old.length))
        for word in words.original {
            old.addAttribute(.backgroundColor, value: NSColor.systemRed.withAlphaComponent(0.15),
                             range: NSRange(word.startIndex..<word.endIndex, in: change.original))
        }
        // Do not add a second blank line for a final newline.
        if let last = change.original.last, last.isNewline, old.length > last.utf16.count {
            old.deleteCharacters(in: NSRange((old.length - last.utf16.count)..<old.length))
        }
        let height = ceil(old.boundingRect(with: NSSize(width: width, height: .greatestFiniteMagnitude),
                                           options: [.usesLineFragmentOrigin, .usesFontLeading]).height) + 4
        return (old, height)
    }

    override func drawBackground(in rect: NSRect) {
        super.drawBackground(in: rect)
        for (index, block) in blocks.enumerated() where block.bounds.intersects(rect) {
            if !block.before.isEmpty {
                paint(block.before, color: .systemRed, sign: "−")
                block.deleted.draw(with: block.before.insetBy(dx: textContainerOrigin.x + 5, dy: 2),
                                   options: [.usesLineFragmentOrigin, .usesFontLeading])
            }
            if !block.after.isEmpty { paint(block.after, color: .systemGreen, sign: "+") }
            if !revert.isHidden && revert.tag == index {
                NSColor(Color.action).setStroke()
                let outline = NSBezierPath(rect: block.bounds.insetBy(dx: 1, dy: 1))
                outline.lineWidth = 2
                outline.stroke()
            }
        }
    }

    private func paint(_ rect: NSRect, color: NSColor, sign: String) {
        color.withAlphaComponent(0.1).setFill()
        rect.fill()
        if !revert.isHidden && revert.frame.contains(NSPoint(x: 10, y: rect.minY + 10)) { return }
        sign.draw(at: NSPoint(x: 6, y: rect.minY), withAttributes: [.foregroundColor: color, .font: NSFont.boldSystemFont(ofSize: 14)])
    }

    func reveal(_ index: Int) {
        guard blocks.indices.contains(index) else { return }
        scroll(NSPoint(x: 0, y: max(0, blocks[index].bounds.minY - 24)))
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseMoved, .mouseEnteredAndExited], owner: self)
        addTrackingArea(area)
        tracking = area
        clearHover()
    }

    func clearHover() {
        guard !revert.isHidden else { return }
        revert.isHidden = true
        draft?.restoreHint = nil
        needsDisplay = true
    }

    private func fullyVisible(_ index: Int) -> Bool {
        blocks.indices.contains(index) && visibleRect.contains(blocks[index].bounds)
    }

    override func mouseMoved(with event: NSEvent) {
        super.mouseMoved(with: event)
        let point = convert(event.locationInWindow, from: nil)
        guard let index = blocks.firstIndex(where: { $0.bounds.contains(point) }),
              let diff = draft?.diff, !hasMarkedText(), selectedRange().length == 0 else { clearHover(); return }
        let rect = blocks[index].bounds.intersection(visibleRect)
        if !revert.isHidden && revert.tag == index { return }
        let label = diff.changes[index].restoreLabel
        let hint = fullyVisible(index) ? label : "Preview: " + label
        revert.toolTip = hint
        revert.setAccessibilityLabel(hint)
        draft?.restoreHint = hint
        revert.tag = index
        revert.frame = NSRect(x: 1, y: max(rect.minY, min(point.y - 10, rect.maxY - 20)), width: 20, height: 20)
        revert.isHidden = false
        needsDisplay = true
    }

    override func mouseExited(with event: NSEvent) {
        super.mouseExited(with: event)
        clearHover()
    }

    @objc private func restoreHovered() {
        requestRestore([revert.tag])
    }

    func requestRestore(_ indices: [Int], scope: InstructionRestore.Scope = .changes) {
        guard let draft, let diff = draft.diff, !hasMarkedText() else { return }
        let plan = InstructionRestore(draftText: draft.text, changes: indices.map { diff.changes[$0] }, scope: scope)
        clearHover()
        if scope == .template || selectedRange().length > 0 || !indices.allSatisfy(fullyVisible) {
            draft.restorePreview = plan
        } else {
            apply(plan)
        }
    }

    // One edit, hence one undo, even when a section contains several separate changes.
    func apply(_ plan: InstructionRestore) {
        draft?.restorePreview = nil
        guard !hasMarkedText(), string.utf8.elementsEqual(plan.draftText.utf8) else { return }
        let changes = plan.changes
        guard let first = changes.first, let last = changes.last else { return }
        let start = first.range.location
        let range = NSRange(start..<NSMaxRange(last.range))
        let replacement = NSMutableString(string: (string as NSString).substring(with: range))
        for change in changes.reversed() {
            replacement.replaceCharacters(in: NSRange(location: change.range.location - start, length: change.range.length),
                                          with: change.original)
        }
        window?.makeFirstResponder(self)
        breakUndoCoalescing()
        insertText(replacement as String, replacementRange: range)
        breakUndoCoalescing()
        setSelectedRange(NSRange(location: start, length: 0))
        scrollRangeToVisible(selectedRange())
    }
}
