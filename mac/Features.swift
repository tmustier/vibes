import SwiftUI

extension Feature {
    var description: (title: String, summary: String) {
        switch id {
        case "agent-skills": ("Shared skills", "Share skills with Claude Code, Codex and other agents.")
        case "amp-orbs": ("Amp orbs", "Send a task to a cloud agent with Amp. Follow its progress and steer it from Pi.")
        case "anthropic-gzip": ("Claude compression", "Compress large requests sent directly to Anthropic.")
        case "background-compaction": ("Background compaction", "Prepare a summary while Pi keeps working. This can use extra quota if the session ends before Pi needs it.")
        case "cachemire": ("Cachemire", "Inspect prompt caching with /cache.")
        case "claude-artifacts": ("Claude artifacts", "Turn a brief into a slide deck, interactive page or dashboard you can share on claude.ai.")
        case "claude-code": ("Claude Code", "Use your Claude subscription. Sign in with claude auth login.")
        case "code-actions": ("Reuse code and paths", "Find a command, path or code block in recent replies. Copy it or put it back in the editor.")
        case "codex-provider": ("Pi Codex Provider", "Use /persistent and audio input on GPT-6.3 Astra. Check quota with /openai-codex usage. Vibes ships this provider, not Codex Conversion.")
        case "composer-predictions": ("Composer predictions", "Suggest a follow-up with one extra model request. Press Tab to insert it.")
        case "contextimate": ("Context usage", "See what fills the context window at startup.")
        case "extending-pi": ("Extending Pi", "Give Pi instructions for building extensions.")
        case "fast-mode": ("Fast mode", "Control response speed with /fast. Usage costs can change.")
        case "goal": ("Goals", "Set an objective with /goal. Pi keeps working across turns until it finishes or needs your help.")
        case "aside": ("Replies while working", "Get a short answer at once when you message Pi mid-task. Pi still acts on the message at its next step.")
        case "imagegen": ("Image generation", "Turn a description into an image, or edit an existing image with OpenAI.")
        case "inventory": ("Setup inventory", "Report loaded tools during checks. This is not the telemetry opt-out.")
        case "mcp-broker": ("Shared MCP servers", "Trial. Run local MCP servers once for all Pi windows, starting each on first use. Move servers with vibes mcp-broker on.")
        case "meantime": ("Meantime", "Track pace with /pace. Also set enabled in pi-meantime.json.")
        case "non-interactive-bash": ("Noninteractive shell", "Prevent Git and pagers from waiting for input.")
        case "notify": ("Notifications", "Legacy preference. Vibes no longer bundles the completion popup.")
        case "open": ("Open a file or folder", "Open the last file Pi worked on, or give /open a file or folder path.")
        case "papercut": ("Papercuts", "Let Pi record small workflow problems, and report them to your private inbox if one is set.")
        case "mac-app": ("Vibes app", "Build this app during updates when it’s missing and keep it current. Turning it off keeps the app you have.")
        case "park": ("Park sessions", "Free memory while keeping the transcript on screen. Use /park to pause and press any key to resume.")
        case "queue-steer": ("Message queues", "Edit queued messages in place. Queue /compact or /reload to run when Pi finishes.")
        case "radius-api": ("Radius", "Work with Radius tools and organisation settings.")
        case "raw-paste": ("Edit a large paste", "Keep the next paste visible and editable instead of collapsing it into a marker.")
        case "read-agent-instructions": ("Project instructions", "When Pi reads a file, it also reads nearby project rules that apply to that file.")
        case "realtime-voice": ("Live Voice", "Have a real-time conversation with Pi. Speak, hear Pi answer and interrupt to change direction without pressing Send.")
        case "send-approval": ("Send approval", "Ask before sending through Superhuman and Front.")
        case "session-hud": ("Session HUD", "Put the model in the input border and condense the footer.")
        case "session-name": ("Session names", "Name each session after its topic, so terminal tabs are easy to tell apart. Names you set with /name stay.")
        case "shared-guidance": ("Shared guidance", "Load the shared guidance automatically before your personal AGENTS.md. Personal rules override it.")
        case "subagents": ("Subagents", "Let Pi give a task to a background worker or ask another model for a second opinion.")
        case "tips": ("Setup tips", "Show migration advice for older Pi setups.")
        case "tmux": ("tmux", "Teach Pi to run programs in terminal sessions it can revisit. This skill does not install or remove tmux.")
        case "traceline": ("Traceline", "Condense each tool call to a single line. Control + T expands it.")
        case "ui-harness": ("UI Harness", "Let Pi work in your signed-in Chrome tabs and control Mac apps. It can see what you see and act as you.")
        case "update-status": ("Update notices", "Show problems with nightly updates when Pi starts.")
        case "usage": ("Compare model usage", "See how many tokens your sessions used and compare reported costs by model.")
        case "vibes-check": ("Startup checks", "Tell Vibes when Pi has finished starting. Needed for checks.")
        case "voice": ("Dictation", "Speak a message and get editable text in Pi. Check it before you press Return. Transcription runs on your Mac.")
        case "wake": ("Scheduled wake-ups", "Let Pi resume work at a given time, when a process exits or when a file appears.")
        case "web-access": ("Web access", "Search the web by topic, open results and compare sources. You don’t need to supply a URL.")
        case "whimsical": ("Whimsical messages", "Show playful messages while Pi works.")
        case "wut": ("Activity summary", "Use /wut to see what Pi is doing without interrupting it. The automatic check can also spot stuck work.")
        case "you-should-know": ("You should know", "Extra model requests check for decisions you may want to revisit. Open /ysk to review a note and its evidence.")
        default: (id.replacingOccurrences(of: "-", with: " ").capitalized, id)
        }
    }
}

extension Page {
    var ids: [String] { sections.flatMap(\.ids) }

    var sections: [(title: String, ids: [String])] {
        switch self {
        case .appearance: [("Terminal", ["session-hud", "session-name", "composer-predictions", "contextimate", "traceline", "whimsical", "meantime", "cachemire"])]
        case .models: [("Providers and speed", ["claude-code", "codex-provider", "fast-mode", "anthropic-gzip"])]
        case .system: [(rawValue, ["park", "mac-app", "background-compaction", "mcp-broker", "notify", "tips", "inventory", "non-interactive-bash", "papercut", "update-status", "vibes-check"])]
        case .capabilities: [
            ("Browser and desktop", ["ui-harness"]),
            ("Voice", ["voice", "realtime-voice"]),
            ("Research and creation", ["web-access", "imagegen", "claude-artifacts"])
        ]
        case .mainAgent: [(rawValue, ["shared-guidance", "read-agent-instructions"])]
        case .delegation: [(rawValue, ["subagents", "amp-orbs"])]
        case .autonomy: [(rawValue, ["goal", "wake", "queue-steer", "aside", "wut", "you-should-know", "send-approval"])]
        case .shortcuts: [("Pi commands", ["code-actions", "raw-paste", "open", "usage"])]
        case .skills: [
            ("Bundled skills", ["radius-api", "tmux", "extending-pi"]),
            ("Sharing", ["agent-skills"])
        ]
        default: []
        }
    }
}

extension Feature {
    private static let groups = Dictionary(uniqueKeysWithValues: Page.allCases.flatMap { page in
        page.ids.map { ($0, page) }
    })
    var group: Page { Self.groups[id] ?? .system }
}

struct FeatureChoices: View {
    @Environment(Setup.self) var setup
    let feature: Feature

    var body: some View {
        Group {
            Button("Always on") { setup.set(feature, .on) }
            Button("Always off") { setup.set(feature, .off) }
            Divider()
            Button("Restore default") { setup.set(feature, .default) }.disabled(!feature.personal)
        }.disabled(setup.checking)
    }
}

struct ResetButton: View {
    let title: String
    let defaultValue: String
    var keyStop = false
    let reset: () -> Void

    var body: some View {
        Button(action: reset) {
            Image(systemName: "arrow.uturn.backward")
                .frame(width: 24, height: 24).contentShape(Rectangle())
        }.buttonStyle(.plain).foregroundStyle(Color.muted)
            .keyControl(enabled: keyStop, reset)
            .help("Restore default (\(defaultValue))")
            .accessibilityLabel("Restore \(title) to default (\(defaultValue))")
    }
}

struct FeatureSwitch: View {
    @Environment(Setup.self) var setup
    let feature: Feature
    var keyStop = false

    var body: some View {
        let title = feature.description.title
        HStack(spacing: 6) {
            let state = feature.defaultEnabled ? "on" : "off"
            if feature.personal {
                ResetButton(title: title, defaultValue: state) { setup.set(feature, .default) }
            }
            Toggle(title, isOn: Binding(
                get: { feature.enabled },
                set: { setup.set(feature, feature.choice(for: $0)) }
            ))
            .labelsHidden().toggleStyle(.switch).controlSize(.small)
            .help(feature.personal ? "Personal choice. Default: \(state)" : "Following default (\(state))")
            .accessibilityLabel("\(title), \(feature.personal ? "personal choice" : "default")")
            .keyControl(enabled: keyStop) { setup.toggle(feature.id) }
        }.frame(width: 76, alignment: .trailing)
        .disabled(setup.checking)
    }
}

extension Feature {
    var metadata: String {
        let state = defaultEnabled ? "on" : "off"
        let name = action == description.title ? "" : description.title + "  ·  "
        return name + "\(id)  ·  Default: \(state)" + (personal ? "  ·  Override" : "")
    }

    var hasGuide: Bool { group.isAgent || [Page.capabilities, .shortcuts, .skills].contains(group) }
}

extension Setup {
    func guide(for item: Feature) -> Capability? {
        guard item.hasGuide else { return nil }
        return tools?.details(item.id)
    }

    func browserSections(on page: Page, query: String) -> [BrowserSection] {
        let groups: [(String, [Feature])]
        if page == .features || page == .system {
            let items = features.filter {
                page == .features ? (!browser.personalOnly || $0.personal) : $0.group == page
            }.sorted { $0.description.title < $1.description.title }
            let grouped = Dictionary(grouping: items, by: \.group)
            groups = Page.allCases.compactMap { group in grouped[group].map { (group.rawValue, $0) } }
        } else {
            var sections = page.sections
            if page == .appearance {
                let ids = page.ids
                sections.append(("Also in Autonomy", Appearance.previewIDs.filter { !ids.contains($0) }))
            }
            groups = sections.map { ($0.title, $0.ids.compactMap(feature)) }
        }
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return groups.compactMap { title, items in
            let rows = items.compactMap { item -> BrowserRow? in
                let (name, summary) = item.description
                let text = [title, item.id, name, summary, item.action].joined(separator: " ")
                guard term.isEmpty || text.localizedCaseInsensitiveContains(term) else { return nil }
                let needsSetup = item.enabled && guide(for: item)?.prerequisites.contains { !$0.found } == true
                return BrowserRow(id: item.id, title: item.action, help: name + ": " + summary,
                                  feature: item, symbol: needsSetup ? "arrow.down.circle" : nil)
            }
            return rows.isEmpty ? nil : BrowserSection(title: title, rows: rows)
        }
    }
}

struct Features: View {
    let page: Page
    @Environment(Setup.self) private var setup
    @FocusState private var list: Bool
    @FocusState private var detail: Bool
    @State private var search = ""

    var body: some View {
        @Bindable var browser = setup.browser
        let index = page == .features
        let query = index ? $browser.featureQuery : $search
        let sections = setup.browserSections(on: page, query: query.wrappedValue)
        let preferred = page == .capabilities ? sections.flatMap(\.rows).first {
            $0.feature?.enabled == true && $0.id == "ui-harness"
        }?.id : nil
        BrowserPage(page: page, sections: sections, query: query,
                    list: $list, preferred: preferred,
                    filter: index ? (browser.personalOnly ? "Overrides" : nil, { browser.personalOnly = false }) : nil,
                    horizontal: index ? { _, back in browser.personalOnly = !back } : nil,
                    activate: { _ in detail = true }) {
            Toggle("Overrides only", isOn: $browser.personalOnly)
        } detail: { row in
            if let item = row.feature {
                FeatureDetail(item: item, detailFocused: $detail).id(item.id)
            }
        }
    }
}
