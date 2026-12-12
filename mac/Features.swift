import SwiftUI

extension Feature {
    // Unknown names still appear as soon as the installed Vibes package adds them.
    var description: (String, String) {
        switch id {
        case "agent-skills": ("Shared skills", "On update, move personal skills to ~/.agents/skills and share skills with other agents. Also share enabled Computer Use with Claude Code.")
        case "amp-orbs": ("Amp orbs", "Send a task to a cloud agent with Amp. Follow its progress and steer it from Pi.")
        case "anthropic-gzip": ("Claude compression", "Compress large requests sent directly to Anthropic.")
        case "browser": ("Browser", "Give Pi its own browser profile, separate from your signed-in Chrome tabs.")
        case "cachemire": ("Cachemire", "Inspect prompt caching with /cache.")
        case "claude-artifacts": ("Claude artifacts", "Turn a brief into a slide deck, interactive page or dashboard you can share on claude.ai.")
        case "claude-code": ("Claude Code", "Use your Claude subscription. Sign in with claude auth login.")
        case "code-actions": ("Code actions", "Use /code to copy code from Pi’s latest reply.")
        case "codex-provider": ("Pi Codex Provider", "Add persistent tasks, audio input and quota tracking to OpenAI Codex. Pi keeps its own tools.")
        case "composer-predictions": ("Composer predictions", "Suggest a follow-up with one extra model request. Press Tab to insert it.")
        case "computer-use": ("Computer Use", "Control Mac apps through ChatGPT for Work.")
        case "contextimate": ("Context usage", "See what fills the context window at startup.")
        case "continue-shortcut": ("Continue shortcut", "Send “continue” with Control + Shift + Return.")
        case "extending-pi": ("Extending Pi", "Give Pi instructions for building extensions.")
        case "fast-mode": ("Fast mode", "Control response speed with /fast. Usage costs can change.")
        case "files-widget": ("File browser", "Browse files and changes with /readfiles.")
        case "goal": ("Goals", "Keep Pi working towards a goal you set.")
        case "imagegen": ("Image generation", "Turn a description into an image, or edit an existing image with OpenAI.")
        case "inventory": ("Setup inventory", "Record loaded tools when a startup inventory is requested.")
        case "meantime": ("Meantime", "Track pace with /pace. Also set enabled in pi-meantime.json.")
        case "non-interactive-bash": ("Noninteractive shell", "Prevent Git and pagers from waiting for input.")
        case "notify": ("Notifications", "Legacy preference. Vibes no longer bundles the completion popup.")
        case "open": ("Open files", "Open a file in its Mac app with /open.")
        case "papercut": ("Papercuts", "Record small workflow problems locally by default.")
        case "park": ("Park sessions", "Pause idle sessions with /park.")
        case "pi-computer-use": ("Pi Computer Use", "Try the native helper for background desktop control.")
        case "pi-computer-use-mcp": ("Pi Computer Use for Claude", "Experimental. Also turn on Pi Computer Use.")
        case "queue-steer": ("Message queues", "Enter steers Pi. Option + Enter queues a follow-up. This adds two queues you can edit with Option + ↑.")
        case "radius-api": ("Radius", "Work with Radius tools and organisation settings.")
        case "raw-paste": ("Editable paste", "Keep large pastes editable with /paste.")
        case "read-agent-instructions": ("Project instructions", "Load local instructions when Pi reads files.")
        case "realtime-voice": ("Live Voice", "Have a real-time conversation with Pi. Speak, hear Pi answer and interrupt to change direction without pressing Send.")
        case "send-approval": ("Send approval", "Ask before sending through Superhuman and Front.")
        case "session-hud": ("Session HUD", "Put the model in the input border and condense the footer.")
        case "subagents": ("Subagents", "Let Pi delegate work and ask for a second opinion.")
        case "surf": ("Surf", "Work in Chrome through the Surf extension.")
        case "tips": ("Setup tips", "Show migration advice for older Pi setups.")
        case "tmux": ("tmux", "Teach Pi to run programs in terminal sessions it can revisit. This skill does not install or remove tmux.")
        case "traceline": ("Traceline", "Condense each tool call to a single line. Control + T expands it.")
        case "ui-harness": ("UI Harness", "Let Pi work in your signed-in Chrome tabs and control Mac apps. It can see what you see and act as you.")
        case "update-status": ("Update notices", "Show failed or stale updates when Pi starts.")
        case "usage": ("Usage", "Check usage with /usage.")
        case "vibes-check": ("Startup checks", "Tell Vibes when Pi has finished starting. Needed for checks.")
        case "voice": ("Dictation", "Speak a message and get editable text in Pi. Check it before you press Return. Transcription runs on your Mac.")
        case "wake": ("Scheduled wake-ups", "Let Pi resume work later or when a process finishes.")
        case "web-access": ("Web access", "Search the web by topic, open results and compare sources. You don’t need to supply a URL.")
        case "whimsical": ("Whimsical messages", "Show playful messages while Pi works.")
        case "wut": ("Activity summary · /wut", "Ask what Pi is doing without interrupting it. Use /wut auto on or /wut auto off for stuck work.")
        case "you-should-know": ("You should know", "Spot decisions you may want to change while Pi works. Open /ysk to see the evidence or ask Pi to reconsider.")
        default: (id.replacingOccurrences(of: "-", with: " ").capitalized, id)
        }
    }
}

// The sidebar and the searchable index use the same destinations. A live preview
// may also show behaviour settings that affect what appears in the terminal.
extension Page {
    var ids: [String] {
        switch self {
        case .appearance: ["session-hud", "composer-predictions", "contextimate", "traceline", "whimsical", "meantime", "cachemire"]
        case .capabilities, .skills: sections.flatMap { $0.1 }
        case .shortcuts: ["continue-shortcut", "raw-paste", "files-widget", "code-actions", "open", "usage"]
        case .behaviour: ["queue-steer", "you-should-know", "wut", "subagents", "goal", "wake", "park", "read-agent-instructions"]
        case .models: ["claude-code", "fast-mode", "anthropic-gzip"]
        case .system: ["notify", "tips", "inventory", "non-interactive-bash", "papercut", "update-status", "vibes-check"]
        case .maintenance, .overview, .features: []
        }
    }
}

extension Feature {
    var group: Page {
        Page.allCases.first { $0.ids.contains(id) } ?? .system
    }
}

struct FeatureName: View {
    let id: String

    var body: some View {
        Text(id).font(.caption.monospaced()).foregroundStyle(Color.muted)
            .textSelection(.enabled).help("Use this feature name when asking Pi to change it.")
    }
}

struct FeatureSwitch: View {
    @EnvironmentObject var setup: Setup
    let feature: Feature
    var keyStop = false

    var body: some View {
        let title = feature.description.0
        HStack(spacing: 6) {
            let state = feature.defaultEnabled ? "on" : "off"
            if feature.personal {
                Button { setup.set(feature, .default) } label: {
                    Image(systemName: "arrow.uturn.backward")
                        .frame(width: 24, height: 24).contentShape(Rectangle())
                }.buttonStyle(.plain).foregroundStyle(Color.muted)
                    .help("Restore default (\(state))")
                    .accessibilityLabel("Restore \(title) to default (\(state))")
            }
            Toggle(title, isOn: Binding(
                get: { feature.enabled },
                set: { setup.set(feature, feature.choice(for: $0)) }
            ))
            .labelsHidden().toggleStyle(.switch).controlSize(.small)
            .help(feature.personal ? "Personal choice. Default: \(state)" : "Following default (\(state))")
            .accessibilityLabel("\(title), \(feature.personal ? "personal choice" : "default")")
            .modifier(SwitchKeys(enabled: keyStop) { setup.toggle(feature.id) })
        }.frame(width: 76, alignment: .trailing)
        .disabled(setup.loading || setup.checking)
    }
}

private struct SwitchKeys: ViewModifier {
    let enabled: Bool
    let activate: () -> Void
    @ViewBuilder func body(content: Self.Content) -> some View {
        if enabled { content.keyControl(activate) } else { content }
    }
}

extension Setup {
    // Use the same section and row order for rendering and navigation.
    func featureSections(on page: Page) -> [(page: Page, items: [Feature])] {
        let matches = features.filter { feature in
            if page != .features { return feature.group == page }
            let (name, detail) = feature.description
            return (!personalOnly || feature.personal) && (featureQuery.isEmpty ||
                "\(feature.group.rawValue) \(feature.id) \(name) \(detail) \(feature.action)".localizedCaseInsensitiveContains(featureQuery))
        }.sorted { $0.description.0 < $1.description.0 }
        let sections = Dictionary(grouping: matches, by: \.group)
        return Page.allCases.compactMap { group in sections[group].map { (group, $0) } }
    }
}

struct Features: View {
    let page: Page
    @EnvironmentObject var setup: Setup
    @FocusState private var listFocused: Bool
    private var search: String { setup.featureQuery }
    private var personalOnly: Bool { setup.personalOnly }
    @FocusState private var searching: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if page == .features {
                Text("Every switch, grouped by its sidebar page. Search by task, command or feature name.")
                    .foregroundStyle(Color.muted)
                searchBar
            }
            let sections = setup.featureSections(on: page)
            let ids = sections.flatMap { $0.items.map(\.id) }
            let current = setup.selections[page].flatMap { ids.contains($0) ? $0 : nil } ?? ids.first
            if let problem = setup.problem {
                Text("Couldn’t load features").font(.headline)
                Text(problem).textSelection(.enabled)
                Button("Retry") { Task { await setup.refresh() } }.buttonStyle(KeyButton())
                Spacer()
            } else {
                ScrollView {
                    VStack(spacing: 0) {
                        if sections.isEmpty {
                            if setup.loading { ProgressView() }
                            else { ContentUnavailableView("No matching features", systemImage: "magnifyingglass") }
                        }
                        if page == .models { ModelPreferences().padding(.bottom, 16) }
                        VStack(spacing: 0) {
                            ForEach(sections, id: \.page) { section in
                                if page == .features {
                                    Label(section.page.rawValue, systemImage: section.page.icon).font(.headline).foregroundStyle(Color.action)
                                        .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 12)
                                }
                                ForEach(section.items) { feature in
                                    row(feature)
                                        .id(feature.id)
                                        .keyOutline(listFocused && current == feature.id)
                                        .simultaneousGesture(TapGesture().onEnded {
                                            setup.selections[page] = feature.id
                                            listFocused = true
                                        })
                                    Rule()
                                }
                            }
                        }
                        .rowKeys(focus: $listFocused, ids: ids, current: current,
                                 select: { setup.selections[page] = $0 },
                                 horizontal: page == .features ? { setup.personalOnly = !$0 } : nil,
                                 activate: setup.toggle)
                        .typeToFilter(page == .features ? $setup.featureQuery : nil, search: $searching)
                    }.padding(.horizontal, 4)
                }
                .followControls()
                .followSelection(listFocused ? current : nil)
            }
            HStack(spacing: 5) {
                Text("Click \(Image(systemName: "arrow.uturn.backward")) beside a personal choice to restore the default.")
                    .accessibilityLabel("Use the reset arrow beside a personal choice to restore the default.")
                Spacer()
                Text(setup.changed ? "Saved. Run /reload in Pi." : "Changes save automatically.")
            }.font(.callout).foregroundStyle(Color.muted)
        }
        .onKeyPress(.escape) {
            if page == .features { setup.featureQuery = ""; setup.personalOnly = false }
            listFocused = true
            return .handled
        }
    }

    private var searchBar: some View {
        HStack {
            Image(systemName: "magnifyingglass").foregroundStyle(Color.muted)
            TextField("Search features", text: $setup.featureQuery, prompt: Text("Search features").foregroundColor(.muted))
                .textFieldStyle(.plain)
                .autocorrectionDisabled().focused($searching)
                .searchKeys(list: $listFocused)
            if !search.isEmpty {
                Button { setup.featureQuery = "" } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain).accessibilityLabel("Clear search")
            }
            HStack(spacing: 2) {
                filter("All", personal: false)
                filter("Personal", personal: true)
            }
        }.padding(8).panel().keyOutline(searching)
        .background { Button("") { searching = true }.keyboardShortcut("f").hidden() }
    }

    func filter(_ title: String, personal: Bool) -> some View {
        Button { setup.personalOnly = personal; listFocused = true } label: {
            Text(title).padding(.horizontal, 10).frame(height: 23)
                .background(Color.ink.opacity(personalOnly == personal ? 0.12 : 0), in: Capsule())
                .foregroundStyle(personalOnly == personal ? Color.ink : Color.muted)
                .contentShape(Capsule())
        }.buttonStyle(.plain).accessibilityAddTraits(personalOnly == personal ? .isSelected : [])
    }

    func row(_ feature: Feature) -> some View {
        let (title, detail) = feature.description
        return HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                HStack { Text(title).fontWeight(.medium).foregroundStyle(Color.heading); FeatureName(id: feature.id) }
                Text(detail).font(.callout).foregroundStyle(Color.bodyText).fixedSize(horizontal: false, vertical: true)
                if feature.replaced { Text("Off by default while UI Harness is on").font(.caption).foregroundStyle(Color.action) }
            }.help(feature.id)
            Spacer()
            FeatureSwitch(feature: feature)
        }.padding(.vertical, 10).padding(.horizontal, 6).contentShape(Rectangle())
            .contextMenu {
                Button("Always on") { setup.set(feature, .on) }
                Button("Always off") { setup.set(feature, .off) }
                Divider()
                Button("Restore default") { setup.set(feature, .default) }.disabled(!feature.personal)
            }
            .disabled(setup.loading || setup.checking)
    }
}
