import Foundation

@MainActor func testInstructionDiff() throws {
    func restore(_ indices: [Int], _ diff: InstructionDiff, _ text: String) -> String {
        let restored = NSMutableString(string: text)
        for index in indices.reversed() {
            let change = diff.changes[index]
            assert(restored.substring(with: change.range).utf8.elementsEqual(change.current.utf8))
            restored.replaceCharacters(in: change.range, with: change.original)
        }
        return restored as String
    }

    enum RestoreError: Error { case didNotReproduceTemplate }

    @discardableResult func compare(_ template: String, _ text: String) throws -> InstructionDiff {
        let diff = InstructionDiff(template: template, text: text)
        let indices = diff.sections.flatMap(\.indices)
        assert(indices == Array(diff.changes.indices))
        for section in diff.sections {
            assert(section.indices.allSatisfy { diff.changes[$0].title == section.title })
        }
        guard restore(indices, diff, text).utf8.elementsEqual(template.utf8) else {
            throw RestoreError.didNotReproduceTemplate
        }
        return diff
    }

    let intro = "Notes 🌿\r\n# Rules\r\n```md\r\n## Example\r\n```\r\n"
    let about = "## About you\r\nName\r\nKeep this.\r\nOriginal\r\n"
    let personal = "## About Thomas\r\n👨‍💻\r\nKeep this.\r\nEdited\r\n"
    let stable = "### Stable\r\nUnchanged\r\n"
    let deleted = "## Removed\r\nMissing\r\n"
    let added = "## Added\r\nNew\r\n"
    let tail = "## Tail\r\nLast"
    let template = intro + about + deleted + stable + tail
    let text = intro + personal + stable + added + tail
    let same = try compare(template, template)
    assert(same.changes.isEmpty && same.sections.map(\.title) == ["Rules", "About you", "Removed", "Stable", "Tail"])
    let diff = try compare(template, text)
    assert(diff.sections.map(\.title) == ["Rules", "About Thomas", "Removed", "Stable", "Added", "Tail"])
    assert(diff.sections.map(\.level) == [1, 2, 2, 3, 2, 2])
    assert(diff.sections.map(\.indices) == [[], [0, 1], [2], [], [3], []])
    assert(diff.sections.map(\.removed) == [false, false, true, false, false, false])
    assert(diff.sections[1].start == intro.utf16.count)
    assert(diff.sections[2].start == diff.sections[3].start)
    assert(diff.changes[1].current == "Edited\r\n" && diff.changes[1].original == "Original\r\n")
    assert(diff.changes[2].range == NSRange(location: (intro + personal).utf16.count, length: 0))
    assert(restore([1], diff, text) == text.replacingOccurrences(of: "Edited", with: "Original"))
    assert(restore(diff.sections[1].indices, diff, text) == intro + about + stable + added + tail)
    assert(restore([2], diff, text) == intro + personal + deleted + stable + added + tail)
    assert(restore([3], diff, text) == intro + personal + stable + tail)

    let appended = tail + "\r\n\r\n" + added
    let insertion = try compare(tail, appended)
    assert(insertion.sections.map(\.indices) == [[], [0]])
    assert(insertion.sections.last?.start == (tail + "\r\n\r\n").utf16.count)
    let deletion = try compare(appended, tail)
    assert(deletion.sections.map(\.indices) == [[], [0]])
    assert(deletion.changes.first?.range == NSRange(location: tail.utf16.count, length: 0))
    assert(deletion.changes.first?.original == "\r\n\r\n" + added)
    let consecutive = try compare(stable + deleted + tail, stable)
    assert(consecutive.changes.count == 2 && consecutive.changes[0].range == consecutive.changes[1].range)
    let omitted = try compare(appended + deleted, tail)
    assert(restore([1], omitted, tail) == tail + "\r\n" + deleted)
    let renamed = try compare(deleted + about + stable, personal + stable)
    assert(renamed.sections.map(\.title) == ["Removed", "About Thomas", "Stable"])
    let renamedOnly = try compare("# Draft\nKeep this.", "# Rules\nKeep this.")
    assert(renamedOnly.sections.map(\.title) == ["Rules"])
    let neighboring = try compare(stable + deleted + tail, stable + added + tail)
    assert(neighboring.sections.map(\.indices) == [[], [0], [1], []])
    let duplicate = try compare(stable + stable, stable + stable + "extra")
    assert(duplicate.sections.map(\.indices) == [[], [0]])
    let preamble = try compare("é\n" + tail, "e\u{301}\n" + tail)
    assert(preamble.sections.map(\.indices) == [[0], []])
    let reworded = try compare("Use the old model 🐳", "Use the new model 🐳")
    let words = InstructionDiff.changedWords(reworded.changes[0])
    assert(words.original == ["old"] && words.current == ["new"])

    let paragraph = "## Rules\r\n🐋 Use the blue label.\r\nKeep my personal rule.\r\n"
    let wordDiff = try compare("## Rules\r\n🐋 Use the dark red label.\r\n", paragraph)
    let blue = (paragraph as NSString).range(of: "blue")
    let selected = wordDiff.selectedChange(blue)
    assert(selected?.range == blue && selected?.current == "blue" && selected?.original == "dark red")
    assert(wordDiff.selectedChange(NSRange(location: blue.location, length: 2)) == nil)
    assert(wordDiff.selectedChange((paragraph as NSString).range(of: "label.")) == nil)
    let extra = (paragraph as NSString).range(of: "Keep my personal rule.")
    assert(wordDiff.selectedChange(extra)?.original == "")
    assert(wordDiff.selectedChange(NSRange(location: blue.location, length: 0)) == nil)
    try compare("", "")
    try compare(template, "")
    try compare("", text)
    try compare("No heading\n", "No heading")
    try compare("first\nlast", "first\nnew\nlast")
    let long = String(repeating: "same\n", count: 10_000)
    let sparse = try compare("old\n" + long + "end", "new\n" + long + "changed")
    assert(sparse.changes.count == 2)
    let rewrite = try compare(long, String(repeating: "other\n", count: 10_000))
    assert(rewrite.changes.count == 1)
}
