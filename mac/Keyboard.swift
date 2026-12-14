import SwiftUI

extension Array where Element: Equatable {
    func moving(from current: Element?, backwards: Bool) -> Element? {
        guard let current, let index = firstIndex(of: current) else { return backwards ? last : first }
        let next = index + (backwards ? -1 : 1)
        return indices.contains(next) ? self[next] : current
    }
}

extension CaseIterable where Self: Equatable, AllCases == [Self] {
    func adjacent(backwards: Bool = false) -> Self {
        let items = Self.allCases
        let index = items.firstIndex(of: self)!
        return items[(index + (backwards ? items.count - 1 : 1)) % items.count]
    }
}

extension KeyEquivalent {
    static let backTab: KeyEquivalent = "\u{19}"
}

extension KeyPress {
    // Arrow events also carry function and numeric pad flags.
    var allowsTyping: Bool { modifiers.intersection([.command, .control, .option]).isEmpty }
    var unmodified: Bool { allowsTyping && !modifiers.contains(.shift) }
}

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

    @ViewBuilder func keyControl(enabled: Bool = true, _ activate: @escaping () -> Void) -> some View {
        if enabled { modifier(KeyControl(activate: activate)) } else { self }
    }

    func keyOutline(_ focused: Bool) -> some View {
        overlay {
            if focused {
                RoundedRectangle(cornerRadius: 7).strokeBorder(Color.action, lineWidth: 1.5)
                    .allowsHitTesting(false)
            }
        }
    }

    func followSelection<ID: Hashable>(_ id: ID?) -> some View {
        ScrollViewReader { proxy in
            self.onChange(of: id, initial: true) {
                if let id { proxy.scrollTo(id) }
            }
        }
    }
}
