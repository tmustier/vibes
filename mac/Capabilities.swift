import SwiftUI

struct Prerequisite: Identifiable {
    let id: String
    let found: Bool
    let installer: String?
    init(_ name: String, _ found: Bool, _ installer: String? = nil) {
        id = name; self.found = found; self.installer = installer
    }
}

enum HelperState: Decodable, Equatable {
    case unavailable, notBuilt, installed(path: String)

    var app: URL? {
        guard case .installed(let path) = self else { return nil }
        return URL(filePath: path)
    }
}

struct HelperChecks: Decodable, Equatable {
    let uiHarness, piComputerUse: HelperState
}

struct Capability {
    let prompt: String
    let example: String
    let instructions: String
    var prerequisites: [Prerequisite] = []
    var permissions: [PrivacyPane] = []
    var helper: HelperState?
    var command: String?
    var keys: [(String, String)] = []
}

struct LocalTools: Equatable {
    private let binaries: Set<String>
    private let apps: Set<String>
    private let helpers: HelperChecks

    init(_ installation: Installation, helpers: HelperChecks) {
        self.helpers = helpers
        let path = (installation.environment["PATH"] ?? "").components(separatedBy: ":")
        binaries = Set(["go", "claude", "ffmpeg", "surf", "amp", "tmux"].filter { binary in
            path.contains { FileManager.default.isExecutableFile(atPath: "\($0)/\(binary)") }
        })
        var found = Set<String>()
        let folders = [URL(filePath: "/Applications"), FileManager.default.homeDirectoryForCurrentUser.appending(path: "Applications")]
        for folder in folders {
            for name in ["ChatGPT", "Codex", "Google Chrome"] {
                let app = folder.appending(path: "\(name).app")
                guard let bundle = Bundle(url: app) else { continue }
                if bundle.bundleIdentifier == "com.openai.codex" { found.insert("computer-use") }
                if name == "Google Chrome" { found.insert("chrome") }
            }
        }
        apps = found
    }

    func installed(_ binary: String) -> Bool { binaries.contains(binary) }

    func details(_ id: String, piComputerEnabled: Bool) -> Capability {
        let chrome = Prerequisite("Google Chrome", apps.contains("chrome"), "Chrome")
        let screen: [PrivacyPane] = [.accessibility, .screen]
        switch id {
        case "ui-harness":
            let helper = helpers.uiHarness
            var needs: [Prerequisite] = []
            if helper != .unavailable {
                needs.append(chrome)
                if helper == .notBuilt && !installed("go") { needs.append(Prerequisite("Go for the first build", false, "Go")) }
                needs.append(Prerequisite("UI Harness Mac Tools", helper.app != nil, "Harness"))
            }
            return Capability(prompt: "Compare the bookings in my open Chrome tab with my calendar.",
                example: "I’ll read the signed-in page, then check the dates in Calendar.",
                instructions: "After both permissions are on, run /reload and /ui-harness-setup in Pi to finish connecting Chrome.",
                prerequisites: needs, permissions: screen, helper: helper, command: "/ui-harness-setup")
        case "pi-computer-use":
            let helper = helpers.piComputerUse
            return Capability(prompt: "Arrange my notes beside the spreadsheet.", example: "Move the two Mac windows.",
                instructions: "Once the helper is installed, review both permissions, then run /reload and /computer-use in Pi.",
                prerequisites: helper == .unavailable ? [] : [Prerequisite("Pi Computer Use helper", helper.app != nil, "PiDesktop")],
                permissions: screen, helper: helper, command: "/computer-use")
        case "computer-use":
            return Capability(prompt: "Check this spreadsheet in Excel.", example: "Inspect the open workbook.",
                instructions: "Open ChatGPT for Work and sign in. Run /computer-use-status in Pi and follow the permission prompts for the app macOS names.",
                prerequisites: [Prerequisite("ChatGPT for Work", apps.contains(id), "ChatGPT")], permissions: screen, command: "/computer-use-status")
        case "pi-computer-use-mcp":
            return Capability(prompt: "Use the Mac from Claude Code.", example: "Connect to Pi Computer Use.",
                instructions: "Experimental. Finish Pi Computer Use setup and enable Shared skills in Skills & Prompts. Run a Vibes update to share the tool with Claude Code.",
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
        case "queue-steer":
            return Capability(prompt: "/compact   ⌥ Return", example: "Pi finishes the run, compacts the chat, then delivers the next follow-up.",
                instructions: "Pi already lets you steer with Return and send a follow-up with Option + Return. This adds two editable lists. You can also queue prompts, skills, /compact and /reload. Other extension commands can block the queue.",
                keys: [("⌥ ↑ / ↓", "Select a message and edit it"), ("⌥ T", "Move it between lists"), ("⌥ X", "Mark it for removal"), ("Return / Esc", "Save or cancel edits")])
        case "you-should-know":
            return Capability(prompt: "The two reports use different dates.", example: "Open the note to see the source lines. Ask Pi to check the dates or dismiss the note.",
                instructions: "Use /ysk to open the first note. Pick Explain for more context or Ask agent to send the evidence to Pi. Run /ysk status to check how often it has looked.", command: "/ysk")
        case "wut":
            return Capability(prompt: "/wut", example: "Pi has compared both drafts and is checking which figures changed.",
                instructions: "The automatic check nudges Pi if it repeats itself and can interrupt a tool that looks stuck after 10 minutes. Use /wut auto off to stop these checks without losing the summary.", command: "/wut")
        case "subagents":
            return Capability(prompt: "Ask the oracle to review this change while you run the tests.", example: "A second model reviews the change independently. Pi gets the result when it’s ready.",
                instructions: "Ask for a worker to carry out a separate task using the main model, or the oracle for a second opinion. Both run in the background and use model quota. Ask Pi to show the current runs.", command: "/subagents")
        case "read-agent-instructions":
            return Capability(prompt: "Read the billing tests.", example: "Pi reads the tests and picks up the billing folder’s AGENTS.md in the same step.",
                instructions: "Put rules that only apply to one folder in its AGENTS.md. Pi looks up the directory tree for instructions when it reads a file. It can also pick up CLAUDE.md if there’s no agent instruction file there.")
        case "wake":
            return Capability(prompt: "When the export finishes, check the row count.", example: "Pi waits for the process to exit, then resumes this session to check the file.",
                instructions: "Keep Pi running. Ask for a delay, a time, a process or a file to watch. Use /wakes to see pending wake-ups and /wakes cancel followed by the ID to cancel one.", command: "/wakes")
        case "goal":
            return Capability(prompt: "/goal Fix the failing tests and verify the full suite passes.", example: "Pi checks the result against the objective before it marks the goal complete.",
                instructions: "Set the objective with /goal followed by the task. Use /goal on its own to check progress, /goal pause to stop and /goal resume to continue after a pause or a blocker.", command: "/goal")
        case "continue-shortcut":
            return Capability(prompt: "Continue the current task.", example: "Pi receives “continue” as your next message.",
                instructions: "Press Control + Shift + Return in Pi to send the message.", keys: [("⌃ ⇧ Return", "Send continue")])
        case "files-widget":
            return Capability(prompt: "/readfiles", example: "Browse files and changes without leaving Pi.",
                instructions: "Add a folder path to choose where to start. Use j and k to navigate and Return to view a file.", command: "/readfiles")
        case "code-actions":
            return Capability(prompt: "/code", example: "Search the snippets Pi mentioned, then copy one or insert it into your draft.",
                instructions: "Type to filter the list. Use /code blocks if you only want whole code blocks.", command: "/code",
                keys: [("↑ / ↓", "Select a snippet"), ("Return", "Copy it"), ("→", "Insert it into the editor")])
        case "raw-paste":
            return Capability(prompt: "/paste", example: "Paste a long report, remove the lines you don’t need, then send it.",
                instructions: "Run the command before pasting. It applies to one paste only. The next one uses Pi’s usual compact display.", command: "/paste")
        case "open":
            return Capability(prompt: "/open notes.md", example: "macOS opens notes.md in your usual app for Markdown.",
                instructions: "Run /open on its own for the last path in this session. Add a path to choose another file or open a folder in Finder.", command: "/open")
        case "usage":
            return Capability(prompt: "/usage", example: "Compare recent sessions, then switch to the table for a breakdown by model.",
                instructions: "The dashboard reads local Pi sessions. Costs are based on the usage recorded in those sessions, not your subscription bill.", command: "/usage",
                keys: [("v", "Cycle through graphs, table and insights")])
        case "extending-pi":
            return Capability(prompt: "Add a shortcut for my daily report.", example: "Pi checks how to add a shortcut without changing Pi itself.",
                instructions: "Ask Pi to customise its setup. This skill helps it choose between a setting, a skill and an extension.")
        case "agent-skills":
            return Capability(prompt: "Use the same writing skill in Pi and Claude Code.", example: "Both agents can follow the same instructions.",
                instructions: "This controls skill sharing, not an individual skill. Run a Vibes update to sync the folders.")
        case "claude-artifacts":
            return Capability(prompt: "Turn these notes into five slides for our team.", example: "Pi builds a deck in Claude and returns a link you can share.", instructions: "Enable Claude Code in Scoped models. Sign in with claude auth login in Terminal, then check /claude-code-status in Pi.", prerequisites: [Prerequisite("Claude Code", installed("claude"), "Claude")], command: "claude auth login")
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
        case "files-widget": "/readfiles"
        case "code-actions": "/code"
        case "raw-paste": "/paste"
        case "open": "/open"
        case "usage": "/usage"
        case "send-approval": "Approve before sending"
        default: description.title
        }
    }
}

struct FeatureDetail: View {
    let item: Feature
    let detailFocused: FocusState<Bool>.Binding
    @Environment(Setup.self) private var setup
    @State private var prerequisite = PrerequisiteState.idle
    @State private var installClaude = false

    var body: some View {
        DetailPane(title: item.action, feature: item, metadata: item.metadata,
                   summary: item.description.summary, switchFocus: detailFocused) {
            if let info = setup.guide(for: item) {
                FeatureGuide(item: item, info: info, prerequisite: $prerequisite)
            } else if item.hasGuide {
                ProgressView()
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Preference").sectionTitle()
                    ChoiceBar(choices: [Feature.Choice.default, .on, .off], selection: item.choice,
                              title: { $0 == .default ? "Vibes default" : $0 == .on ? "Always on" : "Always off" }) {
                        setup.set(item, $0)
                    }.disabled(setup.checking)
                    Text("Follow the Vibes default or keep your own choice when the default changes.")
                        .foregroundStyle(Color.bodyText)
                }.padding(14).frame(maxWidth: .infinity, alignment: .leading).panel()
                if setup.page != .models, item.group == .appearance || item.group == .models {
                    Button { setup.browser.openFeature(item) } label: {
                        Label("Open " + item.group.rawValue, systemImage: item.group.icon)
                    }.buttonStyle(KeyButton())
                } else if setup.page == .models, item.id == "codex-provider" {
                    Text("Sign in with /login openai-codex. Persistent mode can use much more quota.")
                        .foregroundStyle(Color.bodyText)
                } else if setup.page == .models, item.id == "claude-code", item.enabled {
                    if setup.tools?.installed("claude") == false {
                        Button("Install Claude Code…") { installClaude = true }.buttonStyle(KeyButton())
                            .alert("Install Claude Code in Terminal?", isPresented: $installClaude) {
                                Button("Cancel", role: .cancel) {}
                                Button("Install") { setup.open("Claude") }
                            }
                    } else {
                        Text("Check your subscription with /claude-code-status.").foregroundStyle(Color.bodyText)
                    }
                }
            }
        }
        .alert("Install in Terminal?", isPresented: Binding(
            get: { prerequisite.confirmation != nil },
            set: { if !$0 { prerequisite.dismiss() } }
        ), presenting: prerequisite.confirmation) { item in
            Button("Cancel", role: .cancel) {}
            Button("Install") { prerequisite.launch(item, open: setup.open) }
        } message: { item in
            Text(item.installer == "ChatGPT" ? "The Vibes updater may quit and replace the older ChatGPT app. Save your work first." : "Install \(item.id) on this Mac. Follow the prompts in Terminal, then return here to recheck.")
        }
    }
}

private struct FeatureGuide: View {
    @Environment(Setup.self) private var setup
    let item: Feature
    let info: Capability
    @Binding var prerequisite: PrerequisiteState

    var body: some View {
        if item.id == "ui-harness" {
            Label("Use Browser for a separate profile. Your signed-in tabs may contain private information and session data.", systemImage: "person.crop.circle")
                .foregroundStyle(Color.bodyText).font(.callout).fixedSize(horizontal: false, vertical: true)
        }
        let live = item.id == "realtime-voice"
        let dictation = item.id == "voice"
        ExamplePanel {
            if live || dictation {
                Label(live ? "⌃ ⌥ Space   Start a conversation" : "⌃ ⌥ Z   Start dictating", systemImage: live ? "waveform" : "mic")
                    .font(.callout.weight(.semibold)).foregroundStyle(Color.action)
            }
            if info.prompt.hasPrefix("/") {
                Label(info.prompt, systemImage: "terminal").font(.body.monospaced()).foregroundStyle(Color.ink)
            } else { Label(info.prompt, systemImage: "person.fill").foregroundStyle(Color.heading) }
            Label(info.example, systemImage: live ? "speaker.wave.2.fill" : dictation ? "text.cursor" : "arrow.turn.down.right")
                .foregroundStyle(Color.bodyText)
            if live { Label("Wait, let’s practise the opening first.", systemImage: "person.fill").foregroundStyle(Color.heading) }
        }
        ForEach(info.keys, id: \.0) { key, action in
            HStack(spacing: 12) {
                Text(key).font(.callout.monospaced()).foregroundStyle(Color.ink)
                    .padding(.horizontal, 8).padding(.vertical, 3).panel().frame(minWidth: 102, alignment: .leading)
                Text(action).font(.callout).foregroundStyle(Color.bodyText)
            }
        }
        if item.replaced { Text("Off by default while UI Harness is on.").foregroundStyle(Color.action) }
        if info.helper == .unavailable || !info.prerequisites.isEmpty {
            HStack {
                Text("On this Mac").sectionTitle()
                Spacer()
                Button("Recheck") { setup.refreshes.recheck() }.buttonStyle(KeyButton())
            }
            if info.helper == .unavailable {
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
                            Button("Install…") { prerequisite = .confirming(need) }.buttonStyle(KeyButton()).disabled(!available)
                                .help(available ? "Install in Terminal" : "Enable the feature first")
                        }
                    }
                    if case .awaitingRecheck(let id) = prerequisite, id == need.id, !need.found {
                        Text("After Terminal finishes, click Recheck.").foregroundStyle(Color.muted)
                    }
                }
            }
        }
        if !info.permissions.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Label("Required permissions", systemImage: "lock.shield.fill").sectionTitle()
                let blocked = info.helper == .notBuilt || info.helper == .unavailable
                Group {
                    switch info.helper {
                    case .unavailable: Text("Recheck the helper before opening System Settings.")
                    case .notBuilt: Text("Install the helper above, then recheck to open System Settings.")
                    case .installed, nil: Text("Open each pane in System Settings to review access.")
                    }
                }.foregroundStyle(Color.bodyText).font(.callout).fixedSize(horizontal: false, vertical: true)
                ForEach(info.permissions, id: \.self) { permission in
                    Button { PrivacyGuide.show(permission, app: info.helper?.app) } label: {
                        HStack {
                            Image(systemName: permission.symbol).frame(width: 18)
                            Text(permission.title)
                            Spacer()
                            Image(systemName: "arrow.up.forward.square")
                        }.foregroundStyle(blocked ? Color.bodyText : Color.action).contentShape(Rectangle())
                    }.buttonStyle(KeyButton()).buttonStyle(.plain).disabled(blocked)
                }
            }.padding(14).panel()
        }
        Rule()
        Text("How to use it").sectionTitle()
        Text(info.instructions).foregroundStyle(Color.bodyText).fixedSize(horizontal: false, vertical: true).lineSpacing(2)
        if let command = info.command {
            CommandRow(command: command)
        }
        if !item.enabled { Text("Switch on and run /reload in Pi to use this.").foregroundStyle(Color.muted) }
    }
}
