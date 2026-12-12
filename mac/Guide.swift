import SwiftUI

struct Guide: View {
    @EnvironmentObject var setup: Setup
    let step: Step
    @State private var started = false
    @State private var copied = ""

    var body: some View {
        GeometryReader { size in
            VStack(spacing: 0) {
                if step == .welcome {
                    Spacer()
                    Signal().accessibilityHidden(true).frame(maxWidth: 600).frame(height: 148).padding(.bottom, 34)
                    heading("Welcome to Personal Vibes", "Set up Pi on your Mac, connect your accounts and choose which tools Pi can use.")
                        .padding(.bottom, 30)
                    primary("Get started") { setup.step = setup.installed ? .connect : .install }
                    if setup.installed {
                        Button("Go to settings") { setup.step = nil }.buttonStyle(KeyButton()).buttonStyle(.plain)
                            .foregroundStyle(Color.muted).padding(.top, 14)
                    }
                    Spacer()
                } else if step == .appearance, let link = setup.libraryLink {
                    ResourceLibrary(link: link).padding(24).padding(.top, 18)
                } else if step == .appearance || step == .capabilities {
                    VStack(spacing: 16) {
                        HStack {
                            Button { setup.step = step.back } label: { Label("Back", systemImage: "chevron.left") }
                                .buttonStyle(KeyButton())
                            Spacer()
                            Text(step == .appearance ? "Personalise your terminal" : "Choose your capabilities")
                                .font(.headline)
                            Spacer()
                            Button(step == .appearance ? "Capabilities →" : "Check setup →") { setup.step = step.next }
                                .buttonStyle(KeyButton()).buttonStyle(ActionButton(primary: true))
                        }
                        if step == .appearance { Appearance() } else { Capabilities() }
                    }.padding(24).padding(.top, 18)
                } else {
                    HStack {
                        Button { setup.step = step.back } label: {
                            Label("Back", systemImage: "chevron.left")
                        }.buttonStyle(KeyButton()).buttonStyle(.plain)
                        Spacer()
                        if setup.installed {
                            Button("Go to settings") { setup.step = nil }.buttonStyle(KeyButton()).buttonStyle(.plain).foregroundStyle(Color.muted)
                        }
                    }.padding(.horizontal, 36).padding(.top, 48)
                    Spacer()
                    HStack(spacing: 6) {
                        ForEach(1...Step.verify.rawValue, id: \.self) { index in
                            Capsule().fill(index <= step.rawValue ? Color.action : Color.muted.opacity(0.2))
                                .frame(width: 24, height: 3)
                        }
                    }.accessibilityElement().accessibilityLabel("Step \(step.rawValue) of \(Step.verify.rawValue)")
                    VStack(spacing: 24) {
                        switch step {
                        case .install: install
                        case .connect: connect
                        case .verify: verify
                        case .welcome, .appearance, .capabilities: EmptyView()
                        }
                    }.frame(width: 480).padding(.vertical, 26)
                    Spacer()
                    Spacer()
                }
            }.frame(width: size.size.width, height: size.size.height)
        }
    }

    func heading(_ title: String, _ text: String) -> some View {
        VStack(spacing: 12) {
            Text(title).font(.system(size: 25, weight: .semibold)).tracking(-0.8)
            Text(text).font(.system(size: 14)).foregroundStyle(Color.muted).lineSpacing(3)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).frame(maxWidth: 430)
        }
    }

    func primary(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).fontWeight(.semibold).frame(minWidth: 136) }
            .buttonStyle(KeyButton()).buttonStyle(ActionButton(primary: true)).keyboardShortcut(.defaultAction)
    }

    @ViewBuilder var install: some View {
        heading("Prepare your Mac", "Terminal installs the Vibes dependencies and the pinned version of Pi. Keep this window open while you follow the prompts.")
        VStack(spacing: 0) {
            Item("terminal", "Before installing", "Install Git, then use nvm to install the Node version in .node-version. You’ll need tmux for the startup check.")
            Rule()
            Item("folder", "Personal checkout", "Use ~/projects/vibes or the checkout linked by ~/.local/bin/vibes. A missing checkout will be cloned from GitHub.")
        }.panel()
        Link("Installation instructions", destination: URL(string: "https://github.com/tmustier/vibes#install-on-a-mac")!)
        if started {
            Text("When Pi opens, return here to continue. Only retry if installation failed.").foregroundStyle(Color.muted)
            HStack {
                Button("Retry installation") { setup.open("Install") }.buttonStyle(KeyButton())
                Button("Check again") { Task { await setup.refresh() } }.buttonStyle(KeyButton())
            }
        } else {
            primary("Install in Terminal") { started = true; setup.open("Install") }
        }
    }

    @ViewBuilder var connect: some View {
        heading("Connect your accounts", "Run /onboard in Pi after signing in. It sets up your personal profile and helps you connect Claude.")
        VStack(spacing: 0) {
            command("ChatGPT", "/login openai-codex")
            Rule()
            command("Personal setup", "/onboard")
            Rule()
            if setup.feature("claude-code")?.enabled == false {
                command("Claude", "/login anthropic")
            } else {
                command("Claude (Terminal)", "claude auth login")
            }
        }.panel()
        Text("Nightly updates are optional. Telemetry has no remote destination by default. [Privacy](https://github.com/tmustier/vibes#privacy)")
            .multilineTextAlignment(.center).foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true)
        HStack(spacing: 16) {
            Button("Open Pi") { setup.open("Pi") }.buttonStyle(KeyButton()).controlSize(.large)
            primary("Personalise Pi") { setup.step = step.next }
        }
    }

    func command(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title).fontWeight(.medium)
            Spacer()
            Text(value).monospaced().textSelection(.enabled)
            Button {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(value, forType: .string)
                copied = value
            } label: {
                Image(systemName: copied == value ? "checkmark" : "doc.on.doc").frame(width: 20)
            }.buttonStyle(KeyButton()).buttonStyle(.borderless).help("Copy \(value)").accessibilityLabel("Copy \(value)")
        }.padding(15)
    }

    @ViewBuilder var verify: some View {
        heading(setup.checkTitle, setup.checkPassed == true
                ? "Run /reload in any open Pi session to apply your choices."
                : "Vibes starts Pi in the background to check for missing tools and conflicts.")
        CheckResult()
        if setup.checkPassed == true {
            primary("Finish") { setup.page = .overview; setup.step = nil }
        } else if !setup.checking {
            primary(setup.checkPassed == false ? "Try again" : "Run check") { Task { await setup.check() } }
        }
    }
}
