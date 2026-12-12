import SwiftUI

struct NavigationStyle: ButtonStyle {
    var selected = false
    @State private var hovered = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(selected || hovered ? Color.ink : Color.muted)
            .background(Color.ink.opacity(selected || configuration.isPressed ? 0.13 : hovered ? 0.05 : 0), in: Capsule())
            .onHover { hovered = $0 }
    }
}

struct Item: View {
    let symbol, title, detail: String
    init(_ symbol: String, _ title: String, _ detail: String) {
        self.symbol = symbol; self.title = title; self.detail = detail
    }
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).font(.system(size: 15)).frame(width: 20)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).fontWeight(.medium)
                Text(detail).foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
        }.padding(.horizontal, 14).padding(.vertical, 13)
    }
}

struct CheckResult: View {
    @EnvironmentObject var setup: Setup
    var body: some View {
        if setup.checking {
            HStack { ProgressView().controlSize(.small); Text("Checking Pi startup…") }
        } else if !setup.output.isEmpty {
            if setup.checkPassed == true && setup.warnings.isEmpty {
                Item("checkmark.circle", "Startup check passed", "Pi reported no startup problems.").panel()
            } else {
                ScrollView {
                    if setup.checkPassed == true {
                        ForEach(setup.warnings, id: \.self) { warning in
                            Item("exclamationmark.triangle", "Review in Pi", String(warning.dropFirst(9))).textSelection(.enabled)
                        }
                    } else {
                        Text(setup.output).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading).padding()
                    }
                }.frame(maxHeight: 155).panel()
            }
        }
    }
}

struct Dashboard: View {
    @EnvironmentObject var setup: Setup
    @State private var confirmUpdate = false
    @FocusState private var action: String?
    var updateTitle: String {
        guard let update = setup.update else { return "No update recorded" }
        return update.ok ? "Last update succeeded" : "Last update failed"
    }
    var featureSummary: String {
        if setup.problem != nil { return "Couldn’t load settings" }
        if setup.features.isEmpty { return "Loading settings…" }
        return "\(setup.features.filter(\.enabled).count) of \(setup.features.count) on, \(setup.features.filter(\.personal).count) personal choices"
    }
    var body: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Signal(layout: .signature).frame(width: 135, height: 27)
                    .accessibilityLabel("Vibes")
                    .padding(.leading, 9).padding(.bottom, 12)
                ForEach(Page.allCases, id: \.self) { page in
                    if page == .features { Rule().frame(height: 1).padding(.vertical, 8) }
                    Button { setup.page = page } label: { nav(page.rawValue, page.icon) }
                        .buttonStyle(NavigationStyle(selected: setup.page == page))
                        .help(page.shortcut.map { "\(page.rawValue) (⌘\($0))" } ?? page.rawValue)
                        .accessibilityAddTraits(setup.page == page ? .isSelected : [])
                }
                Spacer()
                Button { setup.step = .welcome } label: { nav("Setup guide", "book") }.buttonStyle(KeyButton())
                Button { NSWorkspace.shared.open(setup.installation.directory) } label: {
                    nav("Config folder", "folder")
                }.buttonStyle(KeyButton())
            }.buttonStyle(NavigationStyle())
                .padding(.horizontal, 9).padding(.top, 46).padding(.bottom, 12).frame(width: 176)

            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Image(systemName: setup.page.icon)
                    Text(setup.page.rawValue).fontWeight(.medium)
                    Spacer()
                    Button { setup.open("Pi") } label: { Label("Open Pi", systemImage: "terminal") }.buttonStyle(KeyButton())
                }.padding(.horizontal, 14).frame(height: 46)
                Rule()
                Group {
                    switch setup.page {
                    case .overview: overview
                    case .appearance: Appearance()
                    case .capabilities: Capabilities()
                    case .skills: ResourceLibrary(link: setup.libraryLink)
                    case .behaviour, .shortcuts, .models, .system, .features: Features(page: setup.page).id(setup.page)
                    case .maintenance: maintenance
                    }
                }.padding(16).frame(maxWidth: 1080, maxHeight: .infinity, alignment: .topLeading)
                    .frame(maxWidth: .infinity)
            }.background(Color.pane, in: .rect(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Color.edge) }
                .padding([.top, .trailing, .bottom], 8)
        }
    }

    func nav(_ title: String, _ symbol: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: symbol).frame(width: 18)
            Text(title).lineLimit(1).minimumScaleFactor(0.9)
            Spacer(minLength: 0)
        }.font(.system(size: 13, weight: .medium)).padding(.horizontal, 10)
            .frame(height: 31).contentShape(Rectangle())
    }

    private func actions(_ page: Page, _ ids: [String], @ViewBuilder content: () -> some View) -> some View {
        content()
            .task {
                action = setup.selections[page].flatMap { ids.contains($0) ? $0 : nil } ?? ids.first
            }
            .onChange(of: action) { if let action, ids.contains(action) { setup.selections[page] = action } }
            .onKeyPress(keys: [.upArrow, .downArrow], phases: [.down, .repeat]) { key in
                guard key.unmodified else { return .ignored }
                action = ids.moving(from: action, backwards: key.key == .upArrow)
                return .handled
            }
    }

    var overview: some View {
        VStack(alignment: .leading, spacing: 12) {
            Spacer()
            Signal().accessibilityHidden(true).frame(height: 124).padding(.bottom, 26)
            Label("This Mac", systemImage: "laptopcomputer").fontWeight(.medium).foregroundStyle(Color.muted)
            actions(.overview, ["terminal", "switch.2", "arrow.triangle.2.circlepath", "person.crop.circle"]) {
                VStack(spacing: 0) {
                    link("terminal", "Customise Pi", "Preview a session and choose what you see.") { setup.page = .appearance }
                    Rule()
                    link("switch.2", "All features", featureSummary) { setup.page = .features }
                    Rule()
                    link("arrow.triangle.2.circlepath", updateTitle, setup.update?.date ?? "Nightly updates are optional.") { setup.page = .maintenance }
                    Rule()
                    link("person.crop.circle", "Connect accounts", "Sign in to Pi and run /onboard.") { setup.step = .connect }
                }.panel()
            }
            if setup.changed { Text("Run /reload in Pi to apply your feature changes.").foregroundStyle(Color.muted) }
            Spacer()
        }.frame(maxWidth: 536).frame(maxWidth: .infinity)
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
        actions(.maintenance, setup.checking ? ["refresh", "log"] : ["update", "check", "refresh", "log"]) {
            maintenanceControls
        }
    }

    var maintenanceControls: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(spacing: 0) {
                HStack {
                    Item("arrow.triangle.2.circlepath", updateTitle, setup.update?.date ?? "Nightly updates are optional.")
                    Button("Update now…") { confirmUpdate = true }.buttonStyle(KeyButton())
                        .focused($action, equals: "update").disabled(setup.checking).padding(.trailing)
                }
                Rule()
                HStack {
                    Item("stethoscope", "Startup check", setup.checkPassed == nil ? "Look for missing tools and conflicts." : setup.checkTitle)
                    Button("Run check") { Task { await setup.check() } }.buttonStyle(KeyButton())
                        .focused($action, equals: "check").disabled(setup.checking).padding(.trailing)
                }
            }.panel()
            CheckResult()
            Spacer()
            HStack {
                Button("Refresh status") { Task { await setup.refresh() } }.buttonStyle(KeyButton())
                    .focused($action, equals: "refresh").keyboardShortcut("r")
                Button("Show update log") {
                    let log = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Logs/pi-personal-update.log")
                    if !NSWorkspace.shared.open(log) { setup.launchError = "No update log found at \(log.path)." }
                }.buttonStyle(KeyButton()).focused($action, equals: "log")
            }
        }.alert("Update Personal Vibes now?", isPresented: $confirmUpdate) {
            Button("Cancel", role: .cancel) {}
            Button("Update in Terminal") { setup.open("Update") }
        } message: {
            Text("This fast-forwards your Vibes checkout, updates dependencies, settings and Pi, then checks startup. Review any local changes first. Return here when Terminal finishes.")
        }
    }
}

struct Content: View {
    @EnvironmentObject var setup: Setup
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        ZStack {
            Color.shell
            if let step = setup.step { Guide(step: step) }
            else { Dashboard() }
        }
        .foregroundStyle(Color.ink)
        .buttonStyle(ActionButton())
        .tint(Color.action)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: setup.step)
        .ignoresSafeArea()
        .frame(minWidth: 890, minHeight: 630)
        .alert("Vibes", isPresented: Binding(get: { setup.launchError != nil }, set: { _ in setup.launchError = nil })) {
            Button("OK") {}
        } message: { Text(setup.launchError ?? "") }
    }
}
