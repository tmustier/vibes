import SwiftUI

struct StartupSection: Decodable, Equatable {
    let title: String
    let tokens: Int
    var id: String?
}

struct Agents: View {
    let page: Page
    @Environment(Setup.self) private var setup
    @State private var editing: String?
    @State private var guide: String?
    @FocusState private var guideFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let error = setup.featureStore.problem {
                HStack {
                    Text(error).textSelection(.enabled).lineLimit(3).help(error)
                    Spacer()
                    Button("Retry") { Task { await setup.refresh(retry: true) } }.buttonStyle(KeyButton())
                }
            }
            if page == .mainAgent {
                primary
            } else if editing != nil {
                AgentRoles(directory: setup.installation.directory, editing: $editing)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if page == .delegation { delegation } else { autonomy }
                    }.padding(.trailing, 8).padding(.bottom, 10)
                }.followControls()
            }
        }
        .sheet(isPresented: Binding(get: { guide != nil }, set: { if !$0 { guide = nil } })) {
            VStack(alignment: .trailing, spacing: 12) {
                if let id = guide, let item = setup.feature(id) {
                    FeatureDetail(item: item, detailFocused: $guideFocused)
                }
                HStack {
                    if setup.featureStore.state == .saved || setup.featureStore.hasUnsavedChanges {
                        Text(setup.featureStore.status).foregroundStyle(Color.muted)
                    }
                    Spacer()
                    Button("Done") { guide = nil }.keyboardShortcut(.cancelAction)
                }
            }.padding(20).frame(width: 550, height: 470).background(Color.pane)
        }
    }

    @ViewBuilder private var primary: some View {
        let models = setup.modelStore.displayed
        let current = models?.rows.firstIndex { $0.name == models?.current }
        let name = models?.current ?? setup.modelStore.error ?? "Loading models…"
        let thinking = current.flatMap { models?.rows[$0].model?.level } ?? models?.thinking
        HStack(spacing: 10) {
            Image(systemName: "cpu")
            Text("Default model").fontWeight(.medium).foregroundStyle(Color.heading)
            Text(name.isEmpty ? "Pi chooses the model" : name + (thinking.map { " · \($0) thinking" } ?? ""))
                .foregroundStyle(Color.bodyText).lineLimit(1).truncationMode(.middle).help(name)
            Spacer()
            Button("Change…") { openModel(current) }.buttonStyle(KeyButton())
        }.padding(.bottom, 2)
        Rule()
        InstructionEditor()
            .task(id: setup.refreshes.revision) { setup.instructions.refresh() }
        Rule()
        HStack {
            if let item = setup.feature("read-agent-instructions") {
                Button("Read instructions in subfolders") { guide = item.id }
                    .buttonStyle(KeyButton()).buttonStyle(.plain).help(item.description.summary)
                FeatureSwitch(feature: item, keyStop: true)
            }
            Spacer()
            StartupContext()
        }
    }

    @ViewBuilder private var delegation: some View {
        link("text.alignleft", "When to delegate", "Open your personal instructions for when to ask for help or hand off work.") {
            setup.follow(.mainAgent) { setup.instructions.open(.delegation) }
        }.panel()
        group("Where work runs") {
            feature("subagents", "desktopcomputer", "Local agents", "Run background tasks on this Mac alongside Pi.")
            Rule()
            feature("amp-orbs", "cloud", "Amp orbs", setup.tools?.installed("amp") == false
                ? "Install Amp to run tasks in the cloud." : "Run work remotely and steer it from Pi.")
        }
        VStack(alignment: .leading, spacing: 8) {
            Text("Local roles").sectionTitle()
            AgentRoles(directory: setup.installation.directory, editing: $editing)
        }
    }

    @ViewBuilder private var autonomy: some View {
        group("Long-running work") {
            feature("goal", "flag")
            Rule()
            feature("wake", "alarm")
            Rule()
            if let provider = setup.feature("codex-provider"), !provider.enabled {
                link("infinity", "Persistent thinking", "Enable Pi Codex Provider to use Persistent with Astra.") {
                    setup.browser.openFeature(provider)
                }
            } else if let astra = setup.modelStore.displayed?.rows.firstIndex(where: \.isCodexAstra) {
                link("infinity", "Persistent thinking", "Move Astra’s thinking slider beyond Max to start a session. This can use more quota.") {
                    openModel(astra)
                }
            } else {
                link("infinity", "Persistent thinking", "Add openai-codex/gpt-6.3-astra to your cycle to use the Persistent slider.") {
                    openModel(nil)
                }
            }
        }
        group("Supervision") {
            feature("queue-steer", "text.bubble")
            Rule()
            feature("aside", "arrowshape.turn.up.left")
            Rule()
            feature("wut", "waveform.path.ecg", "Activity and stuck work")
            Rule()
            feature("you-should-know", "lightbulb")
        }
        group("Approvals") {
            feature("send-approval", "envelope")
            Rule()
            link("person.badge.shield.checkmark", "Approval instructions", "Open your personal instructions for when Pi should ask permission.") {
                setup.follow(.mainAgent) { setup.instructions.open(.approvals) }
            }
        }
    }

    private func openModel(_ index: Int?) {
        setup.follow(.models) {
            setup.browser.modelQuery = ""
            setup.browser.selections[.models] = index.map(String.init) ?? ModelSettings.addID
        }
    }

    private func group(_ title: String, @ViewBuilder rows: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).sectionTitle()
            VStack(spacing: 0, content: rows).panel()
        }
    }

    private func link(_ icon: String, _ name: String, _ summary: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 0) {
                Item(icon, name, summary)
                Image(systemName: "chevron.right").foregroundStyle(Color.muted).padding(.trailing, 16)
            }.contentShape(Rectangle())
        }.buttonStyle(KeyButton()).buttonStyle(.plain)
    }

    @ViewBuilder private func feature(_ id: String, _ icon: String, _ title: String? = nil, _ detail: String? = nil) -> some View {
        if let item = setup.feature(id) {
            HStack(spacing: 0) {
                Button { guide = id } label: {
                    Item(icon, title ?? item.description.title, detail ?? item.description.summary).contentShape(Rectangle())
                }.buttonStyle(KeyButton()).buttonStyle(.plain).help("Show example and setup")
                FeatureSwitch(feature: item, keyStop: true).padding(.trailing, 14)
            }
        }
    }
}

private struct StartupContext: View {
    @Environment(Setup.self) private var setup
    @State private var expanded = false

    var body: some View {
        let sections = setup.library?.context ?? []
        let total = sections.reduce(0) { $0 + $1.tokens }
        Button { expanded.toggle() } label: {
            Label(total > 0 ? "Startup context · \(total.formatted()) tokens" : "Startup context", systemImage: "chart.bar")
        }.buttonStyle(KeyButton())
        .popover(isPresented: $expanded, arrowEdge: .top) {
            VStack(alignment: .leading, spacing: 12) {
                Text("Estimated tokens at startup").sectionTitle()
                SnapshotLabel()
                if let error = setup.libraryError { Text(error).textSelection(.enabled) }
                if total == 0 { Text("Choose Refresh to check what Pi loads outside a project.") }
                ForEach(sections.indices, id: \.self) { i in
                    let section = sections[i]
                    Rule()
                    HStack {
                        switch section.id {
                        case "skills":
                            jump("Skills & Prompts") {
                                setup.follow(.skills) {
                                    setup.browser.libraryQuery = ""
                                    setup.browser.librarySource = .all
                                }
                            }
                        case "tools":
                            jump("Tools in Extensions") {
                                setup.follow(.extensions) {
                                    setup.browser.extensionQuery = ""
                                    setup.browser.extensionSource = .all
                                }
                            }
                        case let id? where id.hasPrefix("context:"):
                            jump("Personal instructions") {
                                if setup.drafts.mayLeave() { setup.instructions.open(.personal) }
                            }
                        default:
                            Text(section.title)
                        }
                        Spacer()
                        Text(section.tokens.formatted()).monospacedDigit()
                    }
                }
            }.foregroundStyle(Color.bodyText).padding(16).frame(width: 360).background(Color.pane)
        }
    }

    private func jump(_ name: String, action: @escaping () -> Void) -> some View {
        Button { expanded = false; action() } label: {
            Label(name, systemImage: "arrow.right").foregroundStyle(Color.action)
        }.buttonStyle(KeyButton()).buttonStyle(.plain)
    }
}
