import SwiftUI

struct ModelSettings: Decodable {
    let current, thinking: String
    let choices, levels: [String]
    let override: String?
}

extension Installation {
    func modelSettings(_ change: [String] = []) async throws -> ModelSettings {
        let bridge = Bundle.main.resourceURL!.appending(path: "models.mjs")
        let data = try await run(["node", bridge.path, directory.path] + change)
        return try JSONDecoder().decode(ModelSettings.self, from: data)
    }
}

private struct ModelMenu: View {
    let title: String
    @Binding var selection: String
    let choices: [String]
    let empty: String
    @State private var popup = KeyPopup.Popup(frame: .zero, pullsDown: false)

    var body: some View {
        KeyPopup(popup: popup, title: title, labels: choices.map { $0.isEmpty ? empty : $0 },
                 selection: choices.firstIndex(of: selection)) { [choices, value = $selection] index in
            if choices.indices.contains(index) { value.wrappedValue = choices[index] }
        }.fixedSize().keyControl { popup.performClick(nil) }
    }
}

struct ModelPreferences: View {
    @EnvironmentObject var setup: Setup
    @State private var settings: ModelSettings?
    @State private var errorMessage: String?
    @State private var busy = false
    @State private var needsClaude = false
    @State private var confirm = false

    private func refresh(_ change: [String] = []) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        needsClaude = !LocalTools(setup.installation, helpers: nil).installed("claude")
        do {
            settings = try await setup.installation.modelSettings(change)
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func selection(_ field: String, _ value: String, target: String? = nil) -> Binding<String> {
        Binding(get: { value }, set: { next in
            if next != value { Task { await refresh([field, next] + [target].compactMap { $0 }) } }
        })
    }

    private func picker(_ title: String, _ value: Binding<String>, _ choices: [String], empty: String = "") -> some View {
        HStack {
            Text(title)
            ModelMenu(title: title, selection: value, choices: choices, empty: empty)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("New Pi sessions").font(.headline).foregroundStyle(Color.heading)
                Spacer()
                Button("Refresh") { Task { await refresh() } }.buttonStyle(KeyButton())
            }
            if let errorMessage { Text(errorMessage) }
            else if let settings {
                let models = settings.choices.contains(settings.current) ? settings.choices : [settings.current] + settings.choices
                picker("Default model", selection("model", settings.current), models, empty: "Automatic")
                    .disabled(settings.choices.isEmpty)
                picker("Default thinking", selection("thinking", settings.thinking), settings.levels)
                if settings.choices.contains(settings.current) {
                    picker("Thinking for this model", selection("modelThinking", settings.override ?? "", target: settings.current),
                           [""] + settings.levels, empty: "Use default")
                }
                Text("Model settings override the default where supported. Use /model to switch the current session.")
                    .foregroundStyle(Color.bodyText).fixedSize(horizontal: false, vertical: true)
            } else { ProgressView().controlSize(.small) }
            if setup.feature("claude-code")?.enabled == true {
                if needsClaude { Button("Install Claude Code…") { confirm = true }.buttonStyle(KeyButton()) }
                else { Text("Check your Claude subscription in Pi with /claude-code-status.").foregroundStyle(Color.bodyText) }
            }
        }.padding(14).panel().disabled(busy || setup.checking)
            .task { await refresh() }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                Task { await refresh() }
            }
            .alert("Install Claude Code in Terminal?", isPresented: $confirm) {
                Button("Cancel", role: .cancel) {}
                Button("Install") { setup.open("Claude") }
            }
    }
}
