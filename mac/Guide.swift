import SwiftUI

private struct WelcomeSignal: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var start = Date()
    let running: Bool

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { time in
            let phase = reduceMotion ? 0 : time.date.timeIntervalSince(start) * (running ? 2 : 0.55)
            Canvas { context, size in
                let middle = CGPoint(x: size.width / 2, y: size.height / 2)
                let pitch = 8.0
                let columns = Int(middle.x / pitch)
                for column in -columns...columns {
                    let x = Double(column)
                    let fade = exp(-x * x / 760)
                    let level = (0.55 + 0.45 * cos(x * 0.39 - phase)) * fade
                    let radius = 0.7 + 1.7 * fade
                    for row in -9...9 {
                        let edge = Double(abs(row))
                        let lit = min(1, max(0, level * 8 + 1 - edge))
                        let dot = radius * (0.52 + 0.48 * lit)
                        let rect = CGRect(x: middle.x + x * pitch - dot, y: middle.y + Double(row) * pitch - dot,
                                          width: dot * 2, height: dot * 2)
                        let opacity = fade * (0.11 * (1 - edge / 9) + 0.89 * lit)
                        context.fill(Path(ellipseIn: rect), with: .color(Color.action.opacity(opacity)))
                    }
                }
            }
        }.frame(height: 154).accessibilityHidden(true)
    }
}

struct Installer: View {
    @Environment(Setup.self) var setup
    @State private var details = false

    var body: some View {
        VStack(spacing: 0) {
            WelcomeSignal(running: running).padding(.bottom, 28)
            VStack(spacing: 14) {
                switch setup.installationState {
                case .running(let stage):
                    switch stage {
                    case "Homebrew and Apple Command Line Tools":
                        heading("Preparing your Mac", "When Terminal asks for your Mac password, type it and press Return. The letters stay hidden.")
                    case "GitHub sign-in":
                        heading("Sign in to GitHub", "Enter the code from Terminal in Chrome. Use your own GitHub account.")
                    case "Chrome and GitHub tools":
                        heading("Setting up Chrome", "Sign in to Chrome with your work email when it opens. You can keep your current default browser.")
                    default:
                        let title = stage == "GitHub access" ? "Checking your access" : "Installing \(stage)"
                        heading(title, "Keep Terminal open. Vibes will bring you back here when the installation finishes.")
                    }
                    primary("Show Terminal") { NSWorkspace.shared.open(URL(filePath: "/System/Applications/Utilities/Terminal.app")) }
                case .stopped(let stage):
                    heading("Installation paused", "Setup stopped at \(stage). Check the last message in Terminal, then try again.")
                    primary("Try again") { setup.open("Install") }
                case .connect:
                    heading("Sign in to Pi", "Use your work ChatGPT account. Pi will open in Terminal and help you connect your work apps.")
                    primary("Continue with ChatGPT") { setup.open("Connect") }
                    Button("Not now") { setup.skipConnection() }.buttonStyle(.plain).foregroundStyle(Color.muted)
                case .installed: EmptyView()
                case .missing:
                    heading("Welcome to Vibes", "Set up Pi, your AI assistant, on this Mac. You’ll need your Mac password and a GitHub account.")
                    primary("Set up this Mac") { setup.open("Install") }
                    Button("What gets installed?") { details = true }
                        .buttonStyle(.plain).foregroundStyle(Color.muted)
                        .popover(isPresented: $details) {
                            VStack(alignment: .leading, spacing: 12) {
                                Text("Terminal installs Apple’s command line tools, Homebrew, Chrome, GitHub CLI, tmux, Node and Pi as needed. Your default browser stays the same.")
                                InventoryNotice()
                            }.frame(width: 320).fixedSize(horizontal: false, vertical: true).padding(18)
                        }
                }
            }.frame(width: 440).frame(height: 228, alignment: .top)
        }.multilineTextAlignment(.center)
        // One-second refresh interval, agent-default (not a user rule): 2026-12-12
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { _ in
            if setup.installation.state != setup.installationState { Task { await setup.refresh() } }
        }
    }

    private var running: Bool {
        if case .running = setup.installationState { return true }
        return false
    }

    private func heading(_ title: String, _ detail: String) -> some View {
        VStack(spacing: 12) {
            Text(title).font(.system(size: 32, weight: .semibold)).tracking(-1).foregroundStyle(Color.heading)
            Text(detail).font(.system(size: 15)).lineSpacing(3).foregroundStyle(Color.bodyText)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func primary(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.system(size: 15, weight: .semibold)).frame(width: 222, height: 44)
                .foregroundStyle(Color.onAction).background(Color.action, in: Capsule())
        }.buttonStyle(.plain).keyboardShortcut(.defaultAction).padding(.top, 14)
    }
}

private struct InventoryNotice: View {
    var body: some View {
        Text("Vibes updates nightly. It shares your setup inventory and usage totals only with a telemetry destination your setup names, never your conversations. [What’s included](https://github.com/tmustier/vibes#setup-inventory)")
            .foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true)
    }
}

struct Accounts: View {
    @Environment(Setup.self) var setup
    @State private var chatGPTReady: Bool?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(spacing: 0) {
                HStack {
                    Item("person.crop.circle", "ChatGPT", "Use your work subscription in Pi.")
                    Group {
                        switch chatGPTReady {
                        case .some(true): Label("Connected", systemImage: "checkmark.circle").foregroundStyle(Color.ready)
                        case .some(false): Button("Sign in") { setup.open("Login") }.buttonStyle(KeyButton())
                        case .none: ProgressView().controlSize(.small)
                        }
                    }.padding(.trailing)
                }
                Rule()
                HStack {
                    Item("link", "Work apps", "Connect or update your accounts and Mac permissions.")
                    Button("Set up in Pi") { setup.open("Onboard") }.buttonStyle(KeyButton()).padding(.trailing)
                }
            }.panel()
            InventoryNotice()
            Spacer()
        }
        .task(id: setup.refreshes.toolsRevision) {
            guard setup.page == .accounts else { return }
            let result = try? await setup.installation.run(["pi", "auth", "check", "--provider", "openai-codex"])
            if !Task.isCancelled { chatGPTReady = result != nil }
        }
    }
}
