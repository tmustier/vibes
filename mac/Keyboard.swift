import SwiftUI

// One tab stop per list. Arrows follow the visible order and stop at either end.
extension Array where Element: Equatable {
    func moving(from current: Element?, backwards: Bool) -> Element? {
        guard let current, let index = firstIndex(of: current) else { return backwards ? last : first }
        return self[Swift.min(count - 1, Swift.max(0, index + (backwards ? -1 : 1)))]
    }
}

// Tab wraps around sections and tab groups. Arrow keys still stop at the ends.
extension CaseIterable where Self: Equatable, AllCases == [Self] {
    func adjacent(backwards: Bool = false) -> Self {
        let items = Self.allCases
        let index = items.firstIndex(of: self)!
        return items[(index + (backwards ? items.count - 1 : 1)) % items.count]
    }
}

extension KeyPress {
    // Arrow events also carry function and numeric pad flags.
    var unmodified: Bool { modifiers.intersection([.command, .control, .option, .shift]).isEmpty }
}

// Use the native focus chain, including when macOS skips push buttons on Tab.
// Reuse each button's action so key presses follow the same confirmation flow.
struct KeyButton: PrimitiveButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button(configuration).keyControl { configuration.trigger() }
    }
}

private struct KeyControl: ViewModifier {
    @Namespace private var id
    @FocusState private var focused: Bool
    @Environment(\.isEnabled) private var enabled
    let activate: () -> Void

    func body(content: Self.Content) -> some View {
        content.focusable(enabled, interactions: .edit)
            .focused($focused)
            .focusEffectDisabled()
            .keyOutline(focused)
            .id(id)
            .preference(key: FocusedControl.self, value: focused ? id : nil)
            .onKeyPress(keys: [.return, .space], phases: [.down, .repeat]) { key in
                guard enabled, key.unmodified else { return .ignored }
                if key.phase == .down { activate() }
                return .handled
            }
    }
}

// SwiftUI's focusable() on a Picker focuses its wrapper, not the popup.
// Open a real AppKit menu so arrows, type-ahead, Return and Escape stay native.
struct KeyPopup: NSViewRepresentable {
    final class Popup: NSPopUpButton {
        var choose: ((Int) -> Void)?
        @objc func commit() { choose?(indexOfSelectedItem) }
    }

    let popup: Popup
    let title: String
    let labels: [String]
    let selection: Int?
    let choose: (Int) -> Void
    @Environment(\.isEnabled) private var enabled

    func makeNSView(context: Context) -> Popup {
        popup.target = popup
        popup.action = #selector(Popup.commit)
        popup.setAccessibilityLabel(title)
        return popup
    }

    func updateNSView(_ menu: Popup, context: Context) {
        if labels != menu.itemTitles {
            menu.removeAllItems()
            for label in labels { menu.menu?.addItem(withTitle: label, action: nil, keyEquivalent: "") }
        }
        menu.isEnabled = enabled
        if let selection { menu.selectItem(at: selection) }
        menu.choose = choose
    }
}

private struct FocusedControl: PreferenceKey {
    static var defaultValue: Namespace.ID? { nil }
    static func reduce(value: inout Namespace.ID?, nextValue: () -> Namespace.ID?) {
        if let next = nextValue() { value = next }
    }
}

extension View {
    func followControls() -> some View {
        ScrollViewReader { proxy in
            self.onPreferenceChange(FocusedControl.self) { id in
                if let id { proxy.scrollTo(id) }
            }
        }
    }

    func keyControl(_ activate: @escaping () -> Void) -> some View {
        modifier(KeyControl(activate: activate))
    }

    func keyOutline(_ focused: Bool) -> some View {
        overlay {
            if focused {
                RoundedRectangle(cornerRadius: 7).strokeBorder(Color.action, lineWidth: 1.5)
                    .allowsHitTesting(false)
            }
        }
    }

    func rowKeys(focus: FocusState<Bool>.Binding, ids: [String], current: String?,
                 select: @escaping (String) -> Void,
                 horizontal: ((Bool) -> Void)? = nil,
                 activate: @escaping (String) -> Void,
                 toggle: ((String) -> Void)? = nil) -> some View {
        focusable(interactions: .edit)
            .focused(focus)
            .focusEffectDisabled()
            .task { focus.wrappedValue = true }
            .onKeyPress(phases: [.down, .repeat]) { key in
                guard focus.wrappedValue, key.unmodified else {
                    return .ignored
                }
                switch key.key {
                case .upArrow, .downArrow:
                    if let id = ids.moving(from: current, backwards: key.key == .upArrow) { select(id) }
                case .leftArrow, .rightArrow:
                    guard let horizontal else { return .ignored }
                    horizontal(key.key == .leftArrow)
                case .space, .return:
                    guard let current, ids.contains(current) else { return .ignored }
                    if key.phase == .down {
                        if key.key == .space, let toggle { toggle(current) }
                        else { activate(current) }
                    }
                default: return .ignored
                }
                return .handled
            }
    }

    func cycleTabs<T: CaseIterable & Equatable>(_ current: T, select: @escaping (T) -> Void) -> some View
        where T.AllCases == [T] {
        // AppKit can send a backtab character for Shift + Tab.
        onKeyPress(keys: [.tab, "\u{19}"]) { key in
            guard key.modifiers.intersection([.command, .control, .option]).isEmpty else { return .ignored }
            select(current.adjacent(backwards: key.key == "\u{19}" || key.modifiers.contains(.shift)))
            return .handled
        }
    }

    func followSelection(_ id: String?) -> some View {
        ScrollViewReader { proxy in
            self.onChange(of: id, initial: true) {
                if let id { proxy.scrollTo(id) }
            }
        }
    }

    func typeToFilter(_ query: Binding<String>?, search: FocusState<Bool>.Binding) -> some View {
        onKeyPress(characters: .alphanumerics.union(.punctuationCharacters).union(.symbols), phases: .down) { key in
            guard let query, key.modifiers.intersection([.command, .control, .option]).isEmpty else { return .ignored }
            search.wrappedValue = true
            // Focus selects the field's current text. Append only after that selection.
            DispatchQueue.main.async { query.wrappedValue += key.characters }
            return .handled
        }
    }

    func searchKeys(list: FocusState<Bool>.Binding) -> some View {
        onKeyPress(keys: [.upArrow, .downArrow, .return]) { key in
            guard key.unmodified else { return .ignored }
            list.wrappedValue = true
            return .handled
        }
    }
}
