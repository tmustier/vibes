import SwiftUI

struct Item: View {
    let symbol, title, detail: String
    init(_ symbol: String, _ title: String, _ detail: String) {
        self.symbol = symbol; self.title = title; self.detail = detail
    }
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).font(.system(size: 15)).frame(width: 20)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).fontWeight(.medium).foregroundStyle(Color.heading)
                Text(detail).font(.callout).foregroundStyle(Color.bodyText).fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
        }.padding(.horizontal, 14).padding(.vertical, 13)
    }
}

struct CheckResult: View {
    @Environment(Setup.self) var setup
    var body: some View {
        switch setup.verification {
        case .unchecked: EmptyView()
        case .checking, .checkingChangedSettings:
            HStack { ProgressView().controlSize(.small); Text("Checking Pi startup…") }
        case .passed:
            Item("checkmark.circle", "Startup check passed", "Pi reported no startup problems.").panel()
        case .warnings(let messages):
            ScrollView {
                ForEach(messages.indices, id: \.self) { index in
                    Item("exclamationmark.triangle", "Review in Pi", messages[index]).textSelection(.enabled)
                }
            }.frame(maxHeight: 155).panel()
        case .failed(let message):
            ScrollView {
                Text(message).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading).padding()
            }.frame(maxHeight: 155).panel()
        case .invalidated:
            Text("Settings changed. Run the check again.")
        }
    }
}

private struct SectionHost: NSViewRepresentable {
    let page: Page
    let setup: Setup

    final class Container: NSView {
        var sections: [Page: NSView] = [:]
        weak var drafts: DraftGuard?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            drafts?.window = window
        }
    }

    func makeNSView(context: Context) -> Container {
        let container = Container()
        container.drafts = setup.drafts
        return container
    }

    func updateNSView(_ container: Container, context: Context) {
        if let cached = container.sections[page], cached.superview === container { return }
        container.subviews.first?.removeFromSuperview()
        let view: NSView
        if let cached = container.sections[page] {
            view = cached
        } else {
            let host = NSHostingView(rootView: SectionContent(page: page).environment(setup)
                .foregroundStyle(Color.ink).buttonStyle(ActionButton()).tint(Color.action))
            host.sizingOptions = []
            container.sections[page] = host
            view = host
        }
        view.frame = container.bounds
        view.autoresizingMask = [.width, .height]
        container.addSubview(view)
        // SwiftUI remembers the focused row, but AppKit drops the first
        // responder when its hosting view leaves the window.
        container.window?.makeFirstResponder(view)
    }
}

private struct SectionContent: View {
    let page: Page
    @Environment(Setup.self) var setup
    var body: some View {
        switch page {
        case .accounts: Accounts()
        case .appearance: Appearance()
        case .models: ModelPreferences()
        case .extensions: ExtensionBrowser()
        case .skills: ResourceLibrary(link: setup.browser.libraryLink)
        case .mainAgent, .delegation, .autonomy: Agents(page: page)
        case .capabilities, .shortcuts, .system, .features: Features(page: page)
        case .overview, .maintenance: StatusPage(page: page)
        }
    }
}

struct Dashboard: View {
    @Environment(Setup.self) var setup
    var body: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Signal(layout: .signature).frame(width: 135, height: 27)
                    .accessibilityLabel("Vibes")
                    .padding(.leading, 9).padding(.bottom, 12)
                ScrollView {
                    VStack(alignment: .leading, spacing: 1) {
                        ForEach(Page.allCases, id: \.self) { page in
                            if page == .mainAgent {
                                Text("Agents").font(.callout.weight(.semibold)).foregroundStyle(Color.muted)
                                    .accessibilityAddTraits(.isHeader).padding(.leading, 10).padding(.top, 8).padding(.bottom, 3)
                            }
                            if page == .models || page == .features { Rule().padding(.vertical, 5) }
                            let shortcut = page.shortcut(lastAgent: setup.browser.lastAgent)
                            Button { setup.page = page } label: {
                                nav(page.rawValue, page.icon).padding(.leading, page.isAgent ? 10 : 0)
                            }
                            .buttonStyle(NavigationStyle(selected: setup.page == page))
                            .disabled(setup.updating)
                            .help(shortcut.map { "\(page.rawValue) (⌘\($0))" } ?? page.rawValue)
                            .id(page)
                        }
                    }
                }.followSelection(setup.page)
                Button { NSWorkspace.shared.open(setup.installation.directory) } label: {
                    nav("Config folder", "folder")
                }.buttonStyle(KeyButton())
            }.buttonStyle(NavigationStyle())
                .padding(.horizontal, 9).padding(.top, 39).padding(.bottom, 10).frame(width: 176)

            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    if let previous = setup.browser.history.last {
                        Button(action: setup.back) {
                            Label(previous.rawValue, systemImage: "chevron.left")
                        }.buttonStyle(KeyButton()).keyboardShortcut("[").disabled(setup.updating)
                    }
                    Label(setup.page.rawValue, systemImage: setup.page.icon)
                        .font(.title3.weight(.semibold)).foregroundStyle(Color.heading)
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    if setup.page.isAgent && (setup.featureStore.state == .saved || setup.featureStore.state == .saving) {
                        Text(setup.featureStore.status).font(.callout).foregroundStyle(Color.muted)
                            .lineLimit(1).layoutPriority(-1)
                    }
                    switch setup.page {
                    case .extensions, .skills, .mainAgent:
                        if setup.page == .skills && setup.browser.libraryLink != nil {
                            Button { setup.browser.backToStartup() } label: {
                                Label("Startup", systemImage: "chevron.left")
                            }.buttonStyle(KeyButton())
                        }
                        let scanning = setup.refreshes.scan == .scanning
                        Button(scanning ? "Refreshing…" : "Refresh") { Task { await setup.scan() } }
                            .buttonStyle(KeyButton()).keyboardShortcut("r")
                            .disabled(scanning || setup.featureStore.hasUnsavedChanges || setup.checking)
                            .help("Start Pi locally to refresh global extensions, skills and prompts.")
                        if setup.page == .extensions {
                            Button("Ask Pi…") { setup.refreshes.askPi { setup.open("AskPi") } }
                                .buttonStyle(KeyButton()).disabled(scanning)
                                .help("Ask Pi to install or build an extension.")
                        }
                    case .models:
                        Button("Refresh") { Task { await setup.modelStore.refresh() } }
                            .buttonStyle(KeyButton()).keyboardShortcut("r").disabled(setup.modelStore.saving)
                    case .maintenance:
                        Button("Refresh") { Task { await setup.refresh() } }
                            .buttonStyle(KeyButton()).keyboardShortcut("r").disabled(setup.updating).help("Refresh status")
                    default: EmptyView()
                    }
                    Button { setup.open("Pi") } label: { Label("Open Pi", systemImage: "terminal") }.buttonStyle(KeyButton())
                }.padding(.horizontal, 16).frame(height: 48)
                Rule()
                SectionHost(page: setup.page, setup: setup)
                    .padding(16).frame(maxWidth: 1080, maxHeight: .infinity, alignment: .topLeading)
                    .frame(maxWidth: .infinity)
            }.background(Color.pane, in: .rect(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Color.edge) }
                .padding([.top, .trailing, .bottom], 8)
        }
        .background {
            if setup.page.searchable {
                Button("Find", action: setup.browser.findInVisiblePage).keyboardShortcut("f").hidden()
            }
        }
    }

    func nav(_ title: String, _ symbol: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: symbol).frame(width: 18)
            Text(title).lineLimit(1).minimumScaleFactor(0.9)
            Spacer(minLength: 0)
        }.font(.body.weight(.medium))
    }
}

private struct StatusPage: View {
    let page: Page
    @Environment(Setup.self) var setup
    @State private var confirmUpdate = false
    @FocusState private var action: String?
    var updateTitle: String {
        guard let update = setup.update else { return "No update recorded" }
        return update.ok ? "Last update succeeded" : "Last update failed"
    }
    var featureSummary: String {
        if setup.featureStore.problem != nil {
            return setup.featureStore.hasUnsavedChanges ? "Changes not saved" : "Couldn’t load settings"
        }
        if setup.features.isEmpty { return "Loading settings…" }
        return "\(setup.features.filter(\.enabled).count) of \(setup.features.count) on, \(setup.features.filter(\.personal).count) overrides"
    }

    var body: some View {
        if page == .overview {
            overview
        } else {
            actions(setup.checking || setup.updating ? ["log"] : ["update", "check", "log"]) { maintenance }
        }
    }

    private func actions(_ ids: [String], @ViewBuilder content: () -> some View) -> some View {
        content()
            .task {
                action = setup.browser.selections[page].flatMap { ids.contains($0) ? $0 : nil } ?? ids.first
            }
            .onChange(of: action) { if let action, ids.contains(action) { setup.browser.selections[page] = action } }
            .onKeyPress(keys: [.upArrow, .downArrow], phases: [.down, .repeat]) { key in
                guard key.unmodified else { return .ignored }
                action = ids.moving(from: action, backwards: key.key == .upArrow)
                return .handled
            }
    }

    var overview: some View {
        VStack(alignment: .leading, spacing: 12) {
            Spacer()
            Signal().accessibilityHidden(true).frame(height: 62)
            actions(["cpu", "puzzlepiece.extension", "switch.2", "arrow.triangle.2.circlepath"]) {
                VStack(spacing: 10) {
                    let model = setup.modelStore.settings?.current ?? setup.modelStore.error ?? "Loading models…"
                    link("cpu", "Default model", model.isEmpty ? "Pi chooses the model" : model) {
                        setup.follow(.models)
                    }.panel()
                    link("puzzlepiece.extension", "Added by you", setup.library?.summary ?? "View extensions, skills and prompts.") {
                        setup.browser.extensionQuery = ""
                        setup.browser.extensionSource = .added
                        setup.follow(.extensions)
                    }.panel()
                    HStack(spacing: 0) {
                        link("switch.2", "All features", featureSummary) { setup.follow(.features) }
                        Divider().frame(height: 34)
                        link("arrow.triangle.2.circlepath", updateTitle, setup.update?.date ?? "Automatic nightly updates") { setup.follow(.maintenance) }
                    }.panel()
                }
            }
            if setup.featureStore.state == .saved { Text("Run /reload in Pi to apply your feature changes.").foregroundStyle(Color.muted) }
            Spacer()
        }.frame(maxWidth: 590).frame(maxWidth: .infinity)
    }

    func link(_ icon: String, _ name: String, _ detail: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Item(icon, name, detail)
                Image(systemName: "chevron.right").foregroundStyle(Color.muted).padding(.trailing, 20)
            }.contentShape(Rectangle())
        }.buttonStyle(KeyButton()).buttonStyle(.plain).focused($action, equals: icon)
    }

    var maintenance: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(spacing: 0) {
                HStack {
                    if setup.updating {
                        Item("arrow.triangle.2.circlepath", "Updating Vibes…", "You can follow progress in the update log.")
                        ProgressView().controlSize(.small).padding(.trailing)
                    } else {
                        Item("arrow.triangle.2.circlepath", updateTitle, setup.update?.date ?? "Updates run automatically each night.")
                        Button("Update now…") { confirmUpdate = true }.buttonStyle(KeyButton())
                            .focused($action, equals: "update").disabled(!setup.canUpdate).padding(.trailing)
                    }
                }
                Rule()
                HStack {
                    Item("stethoscope", "Startup check", setup.verification.title)
                    Button("Run check") { Task { await setup.check() } }.buttonStyle(KeyButton())
                        .focused($action, equals: "check").disabled(setup.updating || setup.checking || setup.featureStore.hasUnsavedChanges).padding(.trailing)
                }
            }.panel()
            if !setup.updating, let message = setup.updateMessage, !message.isEmpty {
                ScrollView {
                    Text(message).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }.frame(maxHeight: 110) // agent-default (not a user rule): 2026-12-15
            }
            CheckResult()
            if setup.featureStore.hasUnsavedChanges && setup.featureStore.problem != nil {
                Button("Review unsaved changes in All features") { setup.follow(.features) }.buttonStyle(KeyButton())
            }
            if setup.verification.passed {
                Text("Run /reload in any open Pi session to apply your choices.").foregroundStyle(Color.muted)
            }
            Button("Show update log") {
                let log = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Logs/pi-update.log")
                if !NSWorkspace.shared.open(log) { setup.launchError = "No update log found at \(log.path)." }
            }.buttonStyle(KeyButton()).focused($action, equals: "log")
            Spacer()
        }.alert("Run the nightly update now?", isPresented: $confirmUpdate) {
            Button("Cancel", role: .cancel) {}
            Button("Update now") { Task { await setup.updateNow() } }
        } message: {
            Text("This updates Pi, Vibes, Homebrew tools and the commercial workspace. It also runs the startup check and follows your telemetry settings. If the app has changed, Vibes rebuilds it.")
        }
    }
}

struct Content: View {
    @Environment(\.colorScheme) private var scheme
    @Environment(Setup.self) var setup
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        let refreshes = setup.refreshes
        let inputs = setup.previewInputs(light: scheme == .light)
        ZStack {
            Color.shell
            if setup.onboarding { Installer() }
            else { Dashboard() }
        }
        .foregroundStyle(Color.ink)
        .buttonStyle(ActionButton())
        .tint(Color.action)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: setup.onboarding)
        .ignoresSafeArea()
        .task(id: refreshes.revision) { await setup.refresh() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in
            refreshes.resign()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            if refreshes.activate() { Task { await setup.scan() } }
        }
        .task(id: setup.installed ? refreshes.revision : nil) {
            guard setup.installed else { return }
            async let library = refreshes.loadLibrary()
            await setup.modelStore.refresh()
            _ = await library
        }
        .task(id: setup.installed ? refreshes.toolsRevision : nil) {
            if setup.installed { await refreshes.loadTools() }
        }
        .task(id: inputs) {
            if let inputs { await refreshes.loadSample(light: inputs.light) }
        }
        .frame(minWidth: 890, minHeight: 630)
        .alert("Vibes", isPresented: Binding(get: { setup.launchError != nil }, set: { _ in setup.launchError = nil })) {
            Button("OK") {}
        } message: { Text(setup.launchError ?? "") }
    }
}
