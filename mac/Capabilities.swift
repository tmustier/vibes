import SwiftUI

// Only report what can be checked locally. A binary on disk is not a working login or a privacy grant.
struct Prerequisite: Identifiable {
    let id: String
    let found: Bool
    let installer: String?
    init(_ name: String, _ found: Bool, _ installer: String? = nil) {
        id = name; self.found = found; self.installer = installer
    }
}

struct Capability {
    let prompt: String
    let example: String
    let instructions: String
    var prerequisites: [Prerequisite] = []
    var permissions: [PrivacyPane] = []
    var app: URL?
    var command: String?
}

struct LocalTools {
    let path: [String]
    let apps: [String: URL]
    let checkedHelpers: Set<String>

    init(_ installation: Installation, helpers: [String: String]?) {
        path = (installation.environment["PATH"] ?? "").components(separatedBy: ":")
        var found = (helpers ?? [:]).compactMapValues { $0.isEmpty ? nil : URL(filePath: $0) }
        let folders = [URL(filePath: "/Applications"), FileManager.default.homeDirectoryForCurrentUser.appending(path: "Applications")]
        for folder in folders {
            for name in ["ChatGPT", "Codex", "Google Chrome"] {
                let app = folder.appending(path: "\(name).app")
                guard let bundle = Bundle(url: app) else { continue }
                if bundle.bundleIdentifier == "com.openai.codex" && found["computer-use"] == nil { found["computer-use"] = app }
                if name == "Google Chrome" { found["chrome"] = app }
            }
        }
        apps = found
        checkedHelpers = Set((helpers ?? [:]).keys)
    }

    func installed(_ binary: String) -> Bool {
        path.contains { FileManager.default.isExecutableFile(atPath: "\($0)/\(binary)") }
    }

    func details(_ id: String, piComputerEnabled: Bool) -> Capability {
        let chrome = Prerequisite("Google Chrome", apps["chrome"] != nil, "Chrome")
        let screen: [PrivacyPane] = [.accessibility, .screen]
        switch id {
        case "ui-harness":
            var needs = [chrome]
            if apps[id] == nil && !installed("go") { needs.append(Prerequisite("Go for the first build", false, "Go")) }
            needs.append(Prerequisite("UI Harness Mac Tools", apps[id] != nil, "Harness"))
            return Capability(prompt: "Compare the bookings in my open Chrome tab with my calendar.",
                example: "I’ll read the signed-in page, then check the dates in Calendar.",
                instructions: "After both permissions are on, run /reload and /ui-harness-setup in Pi to finish connecting Chrome.",
                prerequisites: needs, permissions: screen, app: apps[id], command: "/ui-harness-setup")
        case "pi-computer-use":
            return Capability(prompt: "Arrange my notes beside the spreadsheet.", example: "Move the two Mac windows.",
                instructions: "Build the helper, review both permissions, then run /reload and /computer-use in Pi.",
                prerequisites: [Prerequisite("Pi Computer Use helper", apps[id] != nil, "PiDesktop")],
                permissions: screen, app: apps[id], command: "/computer-use")
        case "computer-use":
            return Capability(prompt: "Check this spreadsheet in Excel.", example: "Inspect the open workbook.",
                instructions: "Open ChatGPT for Work and sign in. Run /computer-use-status in Pi and follow the permission prompts for the app macOS names.",
                prerequisites: [Prerequisite("ChatGPT for Work", apps[id] != nil, "ChatGPT")], permissions: screen, command: "/computer-use-status")
        case "pi-computer-use-mcp":
            return Capability(prompt: "Use the Mac from Claude Code.", example: "Connect to Pi Computer Use.",
                instructions: "Experimental. Finish Pi Computer Use setup and enable Share skills in Skills & Prompts. Run a Vibes update to share the tool with Claude Code.",
                prerequisites: [Prerequisite("Pi Computer Use switched on", piComputerEnabled), Prerequisite("Claude Code", installed("claude"), "Claude")])
        case "voice":
            return Capability(prompt: "Remind me to send the notes. Actually, make that tomorrow.",
                example: "Your words appear as a draft. Edit the text, then send it.",
                instructions: "Run /voice-settings to download a local model. Record once to request microphone access. FFmpeg is only needed to transcribe files.",
                prerequisites: [Prerequisite("FFmpeg for files (optional)", installed("ffmpeg"), "FFmpeg")], permissions: [.microphone], command: "/voice-settings")
        case "realtime-voice":
            return Capability(prompt: "Quiz me on the proposal, one question at a time.", example: "Let’s start with price. What would you say if they ask for a discount?",
                instructions: "Connect your ChatGPT account in Pi. Use /live-voice to choose a microphone and test a call.", permissions: [.microphone], command: "/live-voice")
        case "surf":
            return Capability(prompt: "Summarise the page open in Chrome.", example: "Read the active tab with Surf.",
                instructions: "Run Surf setup to print the extension path. Follow /onboard to load it into Chrome and verify the connection.",
                prerequisites: [chrome, Prerequisite("Surf command", installed("surf"), "Surf")], command: "/onboard")
        case "browser":
            return Capability(prompt: "Check this page at mobile width.", example: "Open a separate browser.", instructions: "Pi installs Chrome for Testing on first use. No personal Chrome profile is needed.")
        case "amp-orbs":
            return Capability(prompt: "Start an orb to review these changes.", example: "Run a remote Amp thread.", instructions: "Run amp login in Terminal, then /reload in Pi.", prerequisites: [Prerequisite("Amp CLI", installed("amp"), "Amp")], command: "amp login")
        case "codex-provider":
            return Capability(prompt: "Listen to this recording. Where did the customer hesitate?",
                example: "On GPT-6.3 Astra, Pi can hear pauses and tone as well as words.",
                instructions: "Sign in with OpenAI Codex. Select GPT-6.3 Astra for audio or /persistent. Persistent mode can use much more quota.", command: "/codex-provider usage")
        case "extending-pi":
            return Capability(prompt: "Add a shortcut for my daily report.", example: "Pi checks how to add a shortcut without changing Pi itself.",
                instructions: "Ask Pi to customise its setup. This skill helps it choose between a setting, a skill and an extension.")
        case "agent-skills":
            return Capability(prompt: "Use the same writing skill in Pi and Claude Code.", example: "Both agents can follow the same instructions.",
                instructions: "This controls skill sharing, not an individual skill. Run a Vibes update to sync the folders.")
        case "claude-artifacts":
            return Capability(prompt: "Turn these notes into five slides for our team.", example: "Pi builds a deck in Claude and returns a link you can share.", instructions: "Enable Claude Code in Models. Sign in with claude auth login in Terminal, then check /claude-code-status in Pi.", prerequisites: [Prerequisite("Claude Code", installed("claude"), "Claude")], command: "claude auth login")
        case "tmux":
            return Capability(prompt: "Start this build and check on it later.", example: "Pi can return to the same terminal to read the output.", instructions: "Vibes needs tmux for startup checks, even if you turn off this skill.", prerequisites: [Prerequisite("tmux", installed("tmux"), "Tmux")])
        case "imagegen":
            return Capability(prompt: "Illustrate the cover of my report.", example: "Generate an image.", instructions: "Use your existing OpenAI login. On a new Mac, sign in with ChatGPT in Pi.", command: "/login openai-codex")
        case "radius-api":
            return Capability(prompt: "Which Radius organisation am I using?", example: "Check the active organisation.", instructions: "Sign in to Radius in Pi.", command: "/login radius")
        case "send-approval":
            return Capability(prompt: "Send my approved draft.", example: "Ask for confirmation before sending.", instructions: "Connect your own Superhuman or Front account first. This switch controls approval prompts, not account access.", command: "/onboard")
        case "web-access":
            return Capability(prompt: "What changed in the latest macOS release? Link the sources.", example: "Pi searches for release notes, reads the relevant pages and cites them.", instructions: "Ask a question that needs current information. Pi can turn on search when needed.")
        default:
            preconditionFailure("No capability for \(id)")
        }
    }
}

extension Page {
    var sections: [(String, [String])] {
        switch self {
        case .capabilities: [
            ("Browser and desktop", ["ui-harness", "browser", "surf", "computer-use", "pi-computer-use", "pi-computer-use-mcp"]),
            ("Voice", ["voice", "realtime-voice"]),
            ("Research and creation", ["web-access", "imagegen", "claude-artifacts"]),
            ("Agents and automation", ["amp-orbs", "codex-provider"]),
            ("Email", ["send-approval"])
        ]
        case .skills: [
            ("Bundled skills", ["radius-api", "tmux", "extending-pi"]),
            ("Sharing", ["agent-skills"])
        ]
        default: []
        }
    }
}

extension Feature {
    var action: String {
        switch id {
        case "ui-harness": "Control Chrome and Mac"
        case "browser": "Use a separate browser"
        case "surf": "Use Chrome with Surf"
        case "computer-use": "Use Mac with ChatGPT"
        case "pi-computer-use": "Use Pi’s Mac helper"
        case "pi-computer-use-mcp": "Share helper with Claude"
        case "voice": "Dictate a message"
        case "realtime-voice": "Talk in real time"
        case "web-access": "Search the web"
        case "imagegen": "Create and edit images"
        case "claude-artifacts": "Make slides and artifacts"
        case "amp-orbs": "Run cloud agents in Amp"
        case "codex-provider": "Extend Codex"
        case "send-approval": "Approve before sending"
        default: description.0
        }
    }
}

struct Capabilities: View {
    @EnvironmentObject var setup: Setup
    @FocusState private var listFocused: Bool
    @FocusState private var detailFocused: Bool
    private var selected: String? {
        get { setup.selections[.capabilities] }
        nonmutating set { setup.selections[.capabilities] = newValue }
    }
    @State private var tools: LocalTools?
    @State private var pending: Prerequisite?
    @State private var copied: String?
    @State private var launched: String?
    @State private var revision = 0

    private var current: Feature? {
        if let selected, let feature = setup.feature(selected) { return feature }
        let items = Page.capabilities.ids.compactMap { setup.feature($0) }
        return items.first { $0.enabled && ["ui-harness", "pi-computer-use", "computer-use"].contains($0.id) } ?? items.first
    }
    private func details(_ feature: Feature, _ tools: LocalTools) -> Capability {
        tools.details(feature.id, piComputerEnabled: setup.feature("pi-computer-use")?.enabled == true)
    }

    var body: some View {
        HStack(alignment: .top, spacing: 18) {
            ScrollView {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(Page.capabilities.sections, id: \.0) { section in
                        HStack {
                            Text(section.0.uppercased()).font(.system(size: 10, weight: .bold)).tracking(1.1)
                                .foregroundStyle(Color.action).fixedSize()
                            Rule().frame(height: 1)
                        }.padding(.leading, 9).padding(.top, 12).padding(.bottom, 4)
                        ForEach(section.1, id: \.self) { id in
                            if let item = setup.feature(id) {
                                Button { selected = id; listFocused = true } label: {
                                    HStack {
                                        Text(item.action).lineLimit(1).minimumScaleFactor(0.85).foregroundStyle(current?.id == id ? Color.heading : Color.bodyText)
                                        Spacer()
                                        if let tools, item.enabled && details(item, tools).prerequisites.contains(where: { !$0.found }) {
                                            Image(systemName: "arrow.down.circle").help("Review prerequisites")
                                        }
                                        Circle().fill(item.enabled ? Color.action : Color.muted.opacity(0.2)).frame(width: 6, height: 6)
                                    }.padding(.horizontal, 10).frame(height: 30).contentShape(Rectangle())
                                }.buttonStyle(NavigationStyle(selected: current?.id == id))
                                    .accessibilityValue(item.enabled ? "On" : "Off")
                                    .keyOutline(listFocused && current?.id == id).id(id)
                            }
                        }
                    }
                }
            }.frame(width: 224)
                .followSelection(current?.id)
                .rowKeys(focus: $listFocused, ids: Page.capabilities.ids.filter { setup.feature($0) != nil },
                         current: current?.id, select: { selected = $0 },
                         activate: { _ in detailFocused = true }, toggle: setup.toggle)
            Divider()
            if let problem = setup.problem { Text(problem).textSelection(.enabled) }
            else if let feature = current, let tools {
                ScrollView { detail(feature, details(feature, tools), tools).padding(.trailing, 6) }.followControls().id(feature.id)
            } else { ProgressView() }
        }
        .onKeyPress(.escape) { listFocused = true; return .handled }
        .onChange(of: current?.id, initial: true) { _, id in
            if selected == nil { selected = id }
        }
        .task(id: revision) {
            let url = Bundle.main.resourceURL!.appending(path: "requirements.mjs")
            let install = setup.installation
            let data = try? await install.run(["node", url.path, install.root.path])
            let helpers = data.flatMap { try? JSONDecoder().decode([String: String].self, from: $0) }
            if !Task.isCancelled { tools = LocalTools(install, helpers: helpers) }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in revision += 1 }
        .alert("Install in Terminal?", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), presenting: pending) { item in
            Button("Cancel", role: .cancel) {}
            Button("Install") { if let command = item.installer { launched = item.id; setup.open(command) } }
        } message: { item in
            Text(item.installer == "ChatGPT" ? "The Vibes updater may quit and replace the older ChatGPT app. Save your work first." : "Install \(item.id) on this Mac. Follow the prompts in Terminal, then return here to recheck.")
        }
    }

    private func example(_ item: Feature, _ info: Capability) -> some View {
        let live = item.id == "realtime-voice"
        let dictation = item.id == "voice"
        return VStack(alignment: .leading, spacing: 9) {
            if live || dictation {
                Label(live ? "⌃ ⌥ Space   Start a conversation" : "⌃ ⌥ Z   Start dictating", systemImage: live ? "waveform" : "mic")
                    .font(.callout.weight(.semibold)).foregroundStyle(Color.action)
            }
            Label(info.prompt, systemImage: "person.fill").foregroundStyle(Color.heading)
            Label(info.example, systemImage: live ? "speaker.wave.2.fill" : dictation ? "text.cursor" : "arrow.turn.down.right")
                .foregroundStyle(Color.bodyText)
            if live { Label("Wait, let’s practise the opening first.", systemImage: "person.fill").foregroundStyle(Color.heading) }
        }.font(.callout).fixedSize(horizontal: false, vertical: true).padding(12)
            .frame(maxWidth: .infinity, alignment: .leading).background(Color.shell, in: .rect(cornerRadius: 9))
            .panel()
    }

    private func detail(_ item: Feature, _ info: Capability, _ tools: LocalTools) -> some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack {
                Text(item.action).font(.title2).fontWeight(.semibold).foregroundStyle(Color.heading)
                Spacer()
                FeatureSwitch(feature: item, keyStop: true).focused($detailFocused)
            }
            HStack {
                if item.action != item.description.0 { Text(item.description.0).fontWeight(.medium) }
                FeatureName(id: item.id)
            }
            Text(item.description.1).foregroundStyle(Color.bodyText).fixedSize(horizontal: false, vertical: true)
            if item.id == "ui-harness" {
                Label("Use Browser for a separate profile. Your signed-in tabs may contain private information and session data.", systemImage: "person.crop.circle")
                    .foregroundStyle(Color.bodyText).font(.callout).fixedSize(horizontal: false, vertical: true)
            }
            example(item, info)
            if item.replaced { Text("Off by default while UI Harness is on.").foregroundStyle(Color.action) }
            if !info.prerequisites.isEmpty {
                HStack {
                    Text("On this Mac").font(.headline).foregroundStyle(Color.heading)
                    Spacer()
                    Button("Recheck") { revision += 1 }.buttonStyle(KeyButton()).buttonStyle(.plain).foregroundStyle(Color.muted)
                }
                if ["ui-harness", "pi-computer-use"].contains(item.id) && !tools.checkedHelpers.contains(item.id) {
                    Text("Could not verify the installed helper. Check your Vibes installation.")
                } else {
                    ForEach(info.prerequisites) { need in
                        HStack {
                            Image(systemName: need.found ? "checkmark.circle.fill" : "circle").foregroundStyle(need.found ? Color.ready : Color.action)
                            Text(need.id)
                            Spacer()
                            if need.found { Text(need.installer == nil ? "On" : "Installed").foregroundStyle(Color.ready) }
                            else if let installer = need.installer {
                                let available = item.enabled && (installer != "Claude" || setup.feature("claude-code")?.enabled == true)
                                Button("Install…") { pending = need }.buttonStyle(KeyButton()).disabled(!available)
                                    .help(available ? "Install in Terminal" : "Enable the feature first")
                            }
                        }
                        if launched == need.id && !need.found { Text("After Terminal finishes, click Recheck.").foregroundStyle(Color.muted) }
                    }
                }
            }
            if !info.permissions.isEmpty {
                Rule()
                VStack(alignment: .leading, spacing: 8) {
                    Label("Required permissions", systemImage: "lock.shield.fill").font(.headline).foregroundStyle(Color.heading)
                    let missing = ["ui-harness", "pi-computer-use"].contains(item.id) && info.app == nil
                    Text(missing ? "Install the helper above, then recheck to open System Settings." : "Open each pane in System Settings to review access.")
                        .foregroundStyle(Color.bodyText).font(.callout).fixedSize(horizontal: false, vertical: true)
                    ForEach(info.permissions, id: \.self) { permission in
                        Button { PrivacyGuide.show(permission, app: info.app) } label: {
                            HStack {
                                Image(systemName: permission.symbol).frame(width: 18)
                                Text(permission.title)
                                Spacer()
                                Image(systemName: "arrow.up.forward.square")
                            }.foregroundStyle(missing ? Color.bodyText : Color.action).contentShape(Rectangle())
                        }.buttonStyle(KeyButton()).buttonStyle(.plain).disabled(missing)
                    }
                }.padding(12).background(Color.action.opacity(0.085), in: .rect(cornerRadius: 10))
            }
            Rule()
            Text("How to use it").font(.headline).foregroundStyle(Color.heading)
            Text(info.instructions).foregroundStyle(Color.bodyText).fixedSize(horizontal: false, vertical: true).lineSpacing(2)
            if let command = info.command {
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(command, forType: .string)
                    copied = command
                } label: { Label(command, systemImage: copied == command ? "checkmark" : "doc.on.doc") }.buttonStyle(KeyButton()).help("Copy command")
            }
            if !item.enabled { Text("Switch on to use this capability.").foregroundStyle(Color.muted) }
            else if setup.changed { Text("Saved. Run /reload in Pi after setup.").foregroundStyle(Color.muted) }
        }
    }
}
