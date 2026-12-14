import Foundation

struct InstructionChange: Hashable {
    let range: NSRange
    let original: String
    let current: String
    let title: String
}

struct InstructionSection {
    let title: String
    let start: Int
    let level: Int
    let indices: [Int]
    let removed: Bool
}

@MainActor struct InstructionDiff {
    let changes: [InstructionChange]
    let sections: [InstructionSection]

    private struct Part {
        let title: String
        let start: Int
        let level: Int
        var content: String

        var firstWord: String { title.prefix(while: { !$0.isWhitespace }).lowercased() }
        var body: Substring { content.drop(while: { !$0.isNewline }) }
    }

    private static func parts(_ text: String) -> [Part] {
        let source = text as NSString
        let headings = InstructionDraft.outline(text)
        var parts = [Part(title: "Preamble", start: 0, level: 0,
                          content: source.substring(to: headings.first?.start ?? source.length))]
        for (index, heading) in headings.enumerated() {
            let end = index + 1 < headings.count ? headings[index + 1].start : source.length
            parts.append(Part(title: heading.title, start: heading.start, level: heading.level,
                              content: source.substring(with: NSRange(heading.start..<end))))
        }
        return parts
    }

    init(template: String, text: String) {
        var old = Self.parts(template)
        var new = Self.parts(text)
        let pairs = Self.align(old, new)
        var changes: [InstructionChange] = []
        var sections: [InstructionSection] = []
        var offset = 0
        for (position, pair) in pairs.enumerated() {
            let (before, after) = pair
            if position + 1 < pairs.count {
                // An appended section owns the newlines needed to separate it from a formerly
                // unterminated last line. Restoring that section must also restore the old EOF.
                let next = pairs[position + 1]
                if next.before == nil, let after {
                    Self.moveSeparator(&new, after, matching: before.map { old[$0] })
                }
                if next.after == nil, let before {
                    Self.moveSeparator(&old, before, matching: after.map { new[$0] })
                }
            }
            let part = after.map { new[$0] } ?? old[before!]
            let original = before.map { old[$0].content } ?? ""
            let current = after.map { new[$0].content } ?? ""
            let first = changes.count
            if !original.utf8.elementsEqual(current.utf8) {
                changes += Self.hunks(original, current, title: part.title, offset: offset)
            }
            if part.level > 0 || changes.count > first {
                sections.append(InstructionSection(title: part.title, start: after == nil ? offset : part.start,
                                                   level: part.level, indices: Array(first..<changes.count),
                                                   removed: after == nil))
            }
            offset += current.utf16.count
        }
        self.changes = changes
        self.sections = sections
    }

    private static func moveSeparator(_ parts: inout [Part], _ index: Int, matching other: Part?) {
        // Carry the separator through consecutive omissions, so any one restores on its own.
        guard other != nil || parts[index].content.first?.isNewline == true else { return }
        let existing = other?.content.reversed().prefix(while: \.isNewline).count ?? 0
        let extra = parts[index].content.reversed().prefix(while: \.isNewline).count - existing
        guard extra > 0 else { return }
        let separator = parts[index].content.suffix(extra)
        parts[index].content.removeLast(extra)
        parts[index + 1].content = separator + parts[index + 1].content
    }

    // Match headings before comparing lines: identical blank lines in neighboring sections
    // must not pull a deletion into the section that follows it.
    private typealias Pair = (before: Int?, after: Int?)

    private static func align(_ old: [Part], _ new: [Part]) -> [Pair] {
        var pairs: [Pair] = []
        var left = 0
        var right = 0
        let anchors = matches(old.map(\.title), new.map(\.title))
        for (i, j) in anchors + [(old.count, new.count)] {
            // Within a gap, also recognize personalized headings such as About you → About Thomas.
            let names = matches(old[left..<i].map(\.firstWord), new[right..<j].map(\.firstWord))
            let renames = names.map { (left + $0.0, right + $0.1) }
            for (before, after) in renames + [(i, j)] {
                while left < before && right < after && old[left].body == new[right].body {
                    pairs.append((left, right))
                    left += 1
                    right += 1
                }
                while left < before { pairs.append((left, nil)); left += 1 }
                while right < after { pairs.append((nil, right)); right += 1 }
                if before < old.count { pairs.append((before, after)) }
                left = before + 1
                right = after + 1
            }
        }
        return pairs
    }

    private static func lines(_ text: String) -> [Substring] {
        var result: [Substring] = []
        var start = text.startIndex
        for index in text.indices where text[index].isNewline {
            let end = text.index(after: index)
            result.append(text[start..<end])
            start = end
        }
        if start < text.endIndex { result.append(text[start...]) }
        return result
    }

    private static func hunks(_ original: String, _ current: String, title: String, offset: Int) -> [InstructionChange] {
        if original.isEmpty || current.isEmpty {
            let range = NSRange(location: offset, length: current.utf16.count)
            return [InstructionChange(range: range, original: original, current: current, title: title)]
        }
        let old = lines(original)
        let new = lines(current)
        // String equality ignores differences in Unicode normalization. Restores must be exact.
        let anchors = matches(old.map { Data($0.utf8) }, new.map { Data($0.utf8) })
        var result: [InstructionChange] = []
        var left = 0
        var right = 0
        var start = offset
        for (i, j) in anchors + [(old.count, new.count)] {
            if left < i || right < j {
                let replacement = old[left..<i].joined()
                let selection = new[right..<j].joined()
                let range = NSRange(location: start, length: selection.utf16.count)
                result.append(InstructionChange(range: range, original: replacement, current: selection, title: title))
                start += range.length
            }
            if j < new.count { start += new[j].utf16.count }
            left = i + 1
            right = j + 1
        }
        return result
    }

    // Only pair a complete run of changed words between the same anchors used to
    // highlight it. A partial selection must never expand into neighboring edits.
    func selectedChange(_ range: NSRange) -> InstructionChange? {
        guard range.length > 0, let block = changes.first(where: { NSLocationInRange(range.location, $0.range) }),
              NSMaxRange(range) <= NSMaxRange(block.range) else { return nil }
        let local = NSRange(location: range.location - block.range.location, length: range.length)
        let old = block.original.split(whereSeparator: \.isWhitespace)
        let new = block.current.split(whereSeparator: \.isWhitespace)
        let anchors = Self.matches(old, new)
        guard !anchors.isEmpty || block.original.isEmpty else { return nil }
        var left = 0, right = 0
        for (i, j) in anchors + [(old.count, new.count)] {
            if right < j {
                let span = new[right].startIndex..<new[j - 1].endIndex
                if NSRange(span, in: block.current) == local {
                    let replacement = left < i ? String(block.original[old[left].startIndex..<old[i - 1].endIndex]) : ""
                    return InstructionChange(range: range, original: replacement, current: String(block.current[span]), title: block.title)
                }
            }
            left = i + 1
            right = j + 1
        }
        return nil
    }

    static func changedWords(_ change: InstructionChange) -> (original: [Substring], current: [Substring]) {
        let old = change.original.split(whereSeparator: \.isWhitespace)
        let new = change.current.split(whereSeparator: \.isWhitespace)
        let pairs = matches(old, new)
        guard !pairs.isEmpty else { return ([], []) }
        let commonOld = Set(pairs.map(\.0))
        let commonNew = Set(pairs.map(\.1))
        return (old.indices.compactMap { commonOld.contains($0) ? nil : old[$0] },
                new.indices.compactMap { commonNew.contains($0) ? nil : new[$0] })
    }

    private static func matches<Key: Hashable>(_ old: [Key], _ new: [Key]) -> [(Int, Int)] {
        guard !old.isEmpty, !new.isEmpty else { return [] }
        // Bound the worst-case cost of CollectionDifference on the main actor. For large
        // inputs, consume the next matching occurrence in order instead of searching all paths.
        if old.count + new.count > 1_024 { // agent-default (not a user rule): 2026-12-13
            var positions = Dictionary(grouping: new.indices.reversed(), by: { new[$0] })
            var next = 0
            var result: [(Int, Int)] = []
            for i in old.indices {
                while let j = positions[old[i]]?.popLast() {
                    if j >= next {
                        result.append((i, j))
                        next = j + 1
                        break
                    }
                }
            }
            return result
        }
        let diff = new.difference(from: old)
        var removed: Set<Int> = []
        var inserted: Set<Int> = []
        for change in diff {
            switch change {
            case .remove(let index, _, _): removed.insert(index)
            case .insert(let index, _, _): inserted.insert(index)
            }
        }
        return Array(zip(old.indices.filter { !removed.contains($0) }, new.indices.filter { !inserted.contains($0) }))
    }
}
