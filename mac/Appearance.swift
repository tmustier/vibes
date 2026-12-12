import SwiftUI

struct TerminalSample: Decodable {
    struct Block: Decodable {
        struct Run: Decodable { let text: String; let color, fill: [Int]? }
        let runs: [Run]
        let background: [Int]?

        private func tint(_ rgb: [Int]?) -> Color? {
            guard let rgb, rgb.count == 3 else { return nil }
            return Color(red: Double(rgb[0])/255, green: Double(rgb[1])/255, blue: Double(rgb[2])/255)
        }

        // Draw Pi’s two rows of half-blocks without the gaps inserted by font leading.
        var logo: some View {
            Canvas { context, size in
                let cell = size.width / 4
                var x = 0, y = 0
                for run in runs {
                    for glyph in run.text {
                        if glyph == "\n" { x = 0; y += 2; continue }
                        let origin = CGPoint(x: CGFloat(x) * cell, y: CGFloat(y) * cell)
                        let rect = CGRect(origin: origin, size: CGSize(width: cell, height: cell * 2))
                        if let fill = tint(run.fill) { context.fill(Path(rect), with: .color(fill)) }
                        if glyph != " ", let color = tint(run.color) {
                            let height = glyph == "▀" ? cell : cell * 2
                            context.fill(Path(CGRect(origin: origin, size: CGSize(width: cell, height: height))), with: .color(color))
                        }
                        x += 1
                    }
                }
            }.frame(width: 32, height: 32).accessibilityLabel("Pi")
        }

        var view: some View {
            let text = runs.reduce(into: AttributedString()) { result, run in
                var part = AttributedString(run.text)
                part.foregroundColor = tint(run.color)
                result.append(part)
            }
            return Text(text).frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, background == nil ? 0 : 12)
                .background(tint(background) ?? .clear)
        }
    }
    struct Resource: Decodable {
        let name, description: String
    }
    struct Frame: Decodable {
        let reads: [String]
        let reading, steering, followUp, notice: Bool
        let pace: String?
        let reply: String
    }
    struct Spinner: Decodable {
        let frames: [String]
        let interval: TimeInterval
    }
    let resources: [String: [Resource]]
    let timeline: [Frame]
    let spinner: Spinner?
    let blocks: [String: Block]
    let text: [String: String]
}

enum Phase: String, CaseIterable {
    case startup = "Startup", working = "Working", finished = "Finished"

    static func showing(_ id: String?, in current: Self) -> Self {
        switch id {
        case "contextimate": .startup
        case "whimsical", "meantime", "queue-steer": .working
        case "traceline", "you-should-know": current == .startup ? .working : current
        case "cachemire", "composer-predictions": .finished
        default: current
        }
    }
}

private struct InspectedRegion: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        if let next = nextValue() { value = next }
    }
}

struct Appearance: View {
    @EnvironmentObject var setup: Setup
    @FocusState private var listFocused: Bool
    @FocusState private var defaultsFocused: Bool
    private var scene: Phase {
        get { setup.previewPhase }
        nonmutating set { setup.previewPhase = newValue }
    }
    @State private var showExtensions = false
    @State private var second = 0
    @State private var playing = false
    private var selected: String? {
        get { setup.selections[.appearance] }
        nonmutating set { setup.selections[.appearance] = newValue }
    }
    @State private var overSwitch: String?
    @State private var overTerminal: String?
    @State private var inspecting: String?
    @Environment(\.colorScheme) private var scheme
    @State private var compare = false
    @State private var optionDown = false
    @State private var monitor: Any?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var comparing: Bool { compare || optionDown }
    private var focus: String? { overSwitch ?? overTerminal ?? selected }
    static let previewIDs = Page.appearance.ids + ["queue-steer", "you-should-know"]
    private var controls: [Feature] {
        Self.previewIDs.compactMap { setup.feature($0) }
    }

    private var timeline: [TerminalSample.Frame] { setup.preview?.timeline ?? [] }
    private var last: Int { max(0, timeline.count - 1) }
    private var frame: TerminalSample.Frame? {
        scene == .working && timeline.indices.contains(second) ? timeline[second] : nil
    }
    private var running: Bool { scene == .working && playing && second < last && inspecting == nil }

    private func show(_ stage: Phase) {
        scene = stage
        selected = nil
        inspecting = nil
        showExtensions = false
        playing = stage == .working && !reduceMotion
        second = playing ? 0 : last
    }

    // A direct feature selection should reveal the example immediately and hold it still.
    private func reveal(_ id: String) {
        showExtensions = false
        scene = Phase.showing(id, in: scene)
        if scene == .working {
            playing = false
            second = last
        }
    }

    private func highlight(_ id: String) {
        inspecting = nil
        selected = id
        reveal(id)
    }

    private func select(_ id: String) {
        listFocused = true
        inspecting = nil
        selected = selected == id ? nil : id
        reveal(id)
    }

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 4) {
                ForEach(Phase.allCases, id: \.self) { state in
                    Button { show(state); listFocused = true } label: {
                        Text(state.rawValue).fontWeight(.medium).padding(.horizontal, 10).frame(height: 26)
                            .background(Color.ink.opacity(scene == state ? 0.13 : 0), in: Capsule())
                            .foregroundStyle(scene == state ? Color.ink : Color.muted)
                            .contentShape(Capsule())
                    }.buttonStyle(.plain).accessibilityAddTraits(scene == state ? .isSelected : [])
                        .keyOutline(listFocused && selected == nil && scene == state)
                }
                Spacer()
                Button { compare.toggle() } label: {
                    Label(compare ? "My settings" : "Defaults", systemImage: "rectangle.split.2x1")
                }.buttonStyle(KeyButton()).focused($defaultsFocused).help("Compare without saving. You can also hold Option.")
            }
            HStack(alignment: .top, spacing: 14) {
                terminal
                ScrollView {
                    VStack(spacing: 1) {
                        ForEach(controls) { item in
                            if item.id == "queue-steer" {
                                HStack {
                                    Text("ALSO IN BEHAVIOUR").font(.system(size: 10, weight: .bold)).tracking(1).fixedSize()
                                        .foregroundStyle(Color.action)
                                    Rule().frame(height: 1)
                                }.padding(.horizontal, 8).padding(.top, 10).padding(.bottom, 4)
                            }
                            inspector(item)
                        }
                        if inspecting == nil, let selected, let item = setup.feature(selected) {
                            Rule().padding(.vertical, 8)
                            FeatureName(id: item.id)
                                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 8)
                            Text(item.description.1).fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading).foregroundStyle(Color.muted)
                                .padding(.horizontal, 8)
                        }
                        if let problem = setup.problem { Text(problem).textSelection(.enabled) }
                    }
                }.frame(width: 228)
                    .followSelection(selected)
                    .rowKeys(focus: $listFocused, ids: controls.map(\.id), current: selected,
                             select: highlight, horizontal: { backwards in
                        if let next = Phase.allCases.moving(from: scene, backwards: backwards), next != scene {
                            show(next)
                        }
                    }, activate: { id in
                        if inspecting == id { inspecting = nil }
                        else { highlight(id); inspecting = id }
                    }, toggle: { id in
                        if !comparing { setup.toggle(id) }
                    })
                    .cycleTabs(scene, select: show)
            }
            HStack {
                Text(comparing ? "Vibes defaults · preview only" : "Click an element to inspect it. Hold ⌥ to compare defaults.")
                Spacer()
                Text(setup.changed ? "Saved. Run /reload in Pi." : "Changes save automatically.")
            }.font(.callout).foregroundStyle(Color.muted)
        }
        .onKeyPress(.escape) {
            if inspecting != nil { inspecting = nil }
            else if !listFocused { listFocused = true }
            else if selected != nil { selected = nil }
            else { defaultsFocused = true }
            return .handled
        }
        .task(id: scheme) { await setup.loadSample(light: scheme == .light) }
        .onChange(of: last) { if !playing { second = last } }
        .onChange(of: reduceMotion) { if reduceMotion { playing = false; second = last } }
        .task(id: running ? second : nil) {
            guard running else { return }
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            second += 1
        }
        .onChange(of: setup.features) {
            if let inspecting, setup.feature(inspecting)?.enabled != true { self.inspecting = nil }
        }
        .onAppear {
            if scene == .working { second = last }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { event in
                optionDown = event.modifierFlags.contains(.option)
                return event
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in optionDown = false }
        .onDisappear {
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
        }
    }

    private func inspector(_ item: Feature) -> some View {
        HStack(spacing: 2) {
            Button { select(item.id) } label: {
                Text(item.description.0).lineLimit(1).minimumScaleFactor(0.87).frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
            }.buttonStyle(.plain)
            if comparing {
                Text(item.bundleEnabled ? "On" : "Off").foregroundStyle(Color.action)
            } else {
                FeatureSwitch(feature: item)
                    .onChange(of: item.enabled) {
                        reveal(item.id)
                        selected = item.id
                        if inspecting != item.id { inspecting = nil }
                    }
            }
        }.padding(.horizontal, 8).frame(height: 38)
            .background(Color.ink.opacity(focus == item.id ? 0.11 : 0), in: .rect(cornerRadius: 8))
            .contentShape(Rectangle()).onHover { inside in
                if inside { overSwitch = item.id } else if overSwitch == item.id { overSwitch = nil }
            }.help(item.description.1)
            .keyOutline(listFocused && selected == item.id)
            .id(item.id)
    }

    private var playback: some View {
        HStack(spacing: 12) {
            Text("\(second)s / \(last)s").monospacedDigit().foregroundStyle(Color.muted)
            if second < last {
                Button { playing.toggle() } label: {
                    Label(playing ? "Pause" : "Play", systemImage: playing ? "pause.fill" : "play.fill")
                }.buttonStyle(KeyButton())
            }
            Button {
                selected = nil
                inspecting = nil
                second = 0
                playing = true
            } label: { Label("Replay", systemImage: "arrow.counterclockwise") }.buttonStyle(KeyButton())
        }.buttonStyle(.plain).foregroundStyle(Color.action)
    }

    private var terminal: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "terminal")
                Text(scene == .working && last > 0 ? "pi · Sample session" : "pi").lineLimit(1)
                Spacer()
                if scene == .working && last > 0 {
                    playback
                } else if scene == .startup, let date = setup.sample["snapshot"] {
                    Text("Resources · " + date).foregroundStyle(Color.muted)
                        .help("Local startup inventory. Project resources are not included.")
                } else {
                    Text(comparing ? "Vibes defaults" : "Sample session").foregroundStyle(Color.muted)
                }
            }.font(.callout).padding(12)
            Rule()
            GeometryReader { geometry in
                VStack(spacing: 4) {
                    conversation(width: geometry.size.width)
                    editor.fixedSize(horizontal: false, vertical: true)
                }
                .padding(12)
                .font(.system(size: min(14, max(10, (geometry.size.width - 40) / 33)), design: .monospaced))
                .lineSpacing(3)
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.15), value: setup.features)
            }
        }.background(Color.shell, in: .rect(cornerRadius: 11))
            .overlayPreferenceValue(InspectedRegion.self) { anchor in
                if let inspecting, let item = setup.feature(inspecting) {
                    GeometryReader { proxy in
                        let rect = anchor.map { proxy[$0] } ?? .zero
                        let above = rect.midY > proxy.size.height / 2
                        Color.clear.contentShape(Rectangle()).onTapGesture { self.inspecting = nil }
                        floatingInspector(item)
                            .position(x: proxy.size.width / 2, y: anchor == nil ? proxy.size.height / 2 : above
                                ? max(76, rect.minY - 76)
                                : min(proxy.size.height - 76, rect.maxY + 76))
                    }
                }
            }
            .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(Color.edge) }
    }

    private func conversation(width: CGFloat) -> some View {
        GeometryReader { available in
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        transcript
                        Spacer(minLength: 0)
                        if scene != .startup && frame?.notice != false {
                            element("you-should-know") {
                                Text("✦ Heads up · The two start times differ.\n  [Ask agent]  [×]").foregroundStyle(Color.action)
                            }
                        }
                        if scene == .working && frame?.steering != false { queue(width: width) }
                    }.frame(maxWidth: .infinity, minHeight: available.size.height, alignment: .topLeading)
                }
                .followControls()
                .id(scene)
                .onChange(of: selected, initial: true) { _, id in
                    if let id { proxy.scrollTo(id, anchor: .center) }
                }
                .onChange(of: setup.sample["snapshot"]) {
                    if selected == "contextimate" { proxy.scrollTo("contextimate", anchor: .center) }
                }
                .onChange(of: second) {
                    guard scene == .working, selected == nil else { return }
                    if second == 0 { proxy.scrollTo("question", anchor: .top) }
                    else if frame?.steering == true { proxy.scrollTo("queue-steer", anchor: .bottom) }
                }
            }
        }
    }

    // Keep the inspector inside the terminal. An NSPopover can crash AppKit when
    // the component anchoring it reflows as the setting changes.
    private func floatingInspector(_ item: Feature) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(item.description.0).fontWeight(.semibold)
                Spacer()
                if !comparing { FeatureSwitch(feature: item) }
                Button { inspecting = nil } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain).accessibilityLabel("Close inspector").keyboardShortcut(.cancelAction)
            }
            Text(item.description.1).foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true)
            if comparing { Text("Vibes defaults · preview only") }
        }.padding(14).frame(width: 310)
            .background(Color.pane, in: .rect(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Color.edge) }
            .shadow(color: .black.opacity(0.25), radius: 12, y: 5)
    }

    private func queue(width: CGFloat) -> some View {
        element("queue-steer", always: true) {
            let key = (enabled("queue-steer") ? "queue" : "pending") + (frame?.followUp == false ? "-steer" : "")
            if let block = setup.preview?.blocks[key] {
                block.view.lineSpacing(0)
                    .font(.system(size: min(13, (width - 40) / 42), design: .monospaced))
            } else {
                Text("Steering: Focus on the prototype.\nFollow-up: Draft an agenda afterwards.")
            }
        }
    }

    // agent-default (not a user rule): 2026-12-12. Show up to two names if they fit.
    private func resourceRow(_ category: LibraryFilter, _ items: [TerminalSample.Resource]) -> some View {
        HStack(spacing: 8) {
            Text("[\(category.rawValue)]").foregroundStyle(Color.action)
            ViewThatFits(in: .horizontal) {
                resourceNames(category, items, count: 2)
                resourceNames(category, items, count: 1)
                resourceNames(category, items, count: 0)
            }
        }
    }

    private func resourceNames(_ category: LibraryFilter, _ items: [TerminalSample.Resource], count: Int) -> some View {
        HStack(spacing: 6) {
            ForEach(items.prefix(count), id: \.name) { item in
                Button { setup.browse(category, name: item.name) } label: {
                    Text(item.name).underline(color: Color.muted.opacity(0.6))
                }.buttonStyle(KeyButton()).help(item.description.isEmpty ? item.name : item.description)
            }
            if items.count > count {
                Button { setup.browse(category) } label: {
                    Text(count == 0 ? "\(items.count) loaded ›" : "+\(items.count - count) more ›")
                        .foregroundStyle(Color.muted)
                }.buttonStyle(KeyButton()).help("Browse all \(category.rawValue.lowercased())")
            }
        }.fixedSize().buttonStyle(.plain).foregroundStyle(Color.ink)
    }

    private var startup: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .top, spacing: 8) {
                if let logo = setup.preview?.blocks["logo"] { logo.logo } else { Text("Pi") }
                VStack(alignment: .leading, spacing: 1) {
                    Text(setup.sample["version"] ?? "")
                    Text(setup.sample["shortcuts"] ?? "escape interrupt · / commands · ! bash")
                }
            }
            if let scope = setup.sample["scope"], !scope.isEmpty { Text(scope).lineLimit(2).help(scope) }
            VStack(alignment: .leading, spacing: 6) {
                if let names = setup.sample["Context"], !names.isEmpty {
                    HStack {
                        Text("[Context]").foregroundStyle(Color.action)
                        Text(names).lineLimit(1).help(names)
                    }
                }
                ForEach([LibraryFilter.skills, .prompts], id: \.self) { category in
                    if let items = setup.preview?.resources[category.rawValue], !items.isEmpty {
                        resourceRow(category, items)
                    }
                }
                if let extensions = setup.preview?.resources["Extensions"], !extensions.isEmpty {
                    Button { showExtensions.toggle() } label: {
                        HStack {
                            Text("[Extensions]").foregroundStyle(Color.action)
                            Text("\(extensions.count) loaded")
                            Image(systemName: showExtensions ? "chevron.down" : "chevron.right").font(.caption)
                        }
                    }.buttonStyle(KeyButton()).buttonStyle(.plain)
                    if showExtensions { Text(extensions.map(\.name).joined(separator: ", ")).textSelection(.enabled) }
                }
            }
            element("contextimate") {
                Text(setup.sample["contextimate"] ?? "[Contextimate] summary").foregroundStyle(Color.ink)
            }
        }.foregroundStyle(Color.muted).lineSpacing(1)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var transcript: some View {
        if scene == .startup {
            startup
        } else {
            Text(setup.sample["prompt"] ?? " Prepare me for my next meeting.")
                .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
                .background(Color.ink.opacity(0.08)).id("question")
            if frame?.reads.isEmpty != true { toolCalls }
            if scene == .finished {
                Text(setup.sample["reply"] ?? " Your design review starts at 14:30.\n Bring the prototype and the notes from Friday.")
                element("cachemire") { Text(setup.sample["cachemire"] ?? "turn: 2 calls · 8s · 88.9% cached").foregroundStyle(Color.muted) }
            } else {
                if let reply = frame?.reply, !reply.isEmpty { Text(" " + reply) }
                element("meantime") { Text(frame?.pace ?? "◍ tools · 3s").foregroundStyle(Color.muted) }
            }
        }
    }

    private var toolCalls: some View {
        element("traceline", always: true) {
            let compact = enabled("traceline")
            VStack(spacing: compact ? 3 : 9) {
                ForEach(frame?.reads ?? ["notes.md", "team/calendar.md"], id: \.self) { path in
                    let pending = frame?.reading == true && path == frame?.reads.last
                    let key = (compact ? "trace-" : "") + (pending ? "running-" : "") + path
                    if let block = setup.preview?.blocks[key] {
                        block.view
                    } else {
                        Text((compact ? "  ▏ › " : " ") + "read " + path)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, compact ? 0 : 12)
                            .background(compact ? Color.clear : Color.green.opacity(0.16))
                    }
                }
            }
        }
    }

    private var indicator: some View {
        let playful = enabled("whimsical")
        let message = playful ? setup.sample["whimsical"] ?? "⠋ Vibing..." : setup.sample["working"] ?? "⠋ Working"
        return element("whimsical", always: true) {
            if running, !reduceMotion, let spinner = setup.preview?.spinner, !spinner.frames.isEmpty {
                TimelineView(.periodic(from: .now, by: spinner.interval)) { tick in
                    let index = Int(tick.date.timeIntervalSinceReferenceDate / spinner.interval) % spinner.frames.count
                    Text(spinner.frames[index] + message.dropFirst()).accessibilityLabel(String(message.dropFirst()))
                }
            } else {
                Text(message)
            }
        }.foregroundStyle(playful ? Color.action : Color.muted).fixedSize()
    }

    private var editor: some View {
        let stock = setup.sample["editor"]?.components(separatedBy: "\n")
        let border = stock?.first ?? String(repeating: "─", count: 54)
        let cursor = stock?.dropFirst().first ?? "▌"
        let starting = scene == .startup
        let hud = setup.sample[starting ? "startupHUD" : "hud"] ?? "gpt-6.3-astra • medium"
        let footer = starting ? "~/projects\n0%  " + hud : (setup.sample["footer"] ?? "~/projects\n12%/272k  " + hud)
        return VStack(spacing: 0) {
            HStack(spacing: 0) {
                if scene == .working { indicator }
                element("session-hud", anchor: false, always: true) {
                    HStack { Rule().frame(height: 1); if enabled("session-hud") { Text(hud).fixedSize() } }
                }
            }
            if scene == .finished && setup.feature("composer-predictions") != nil {
                element("composer-predictions", alternative: cursor) {
                    Text("▌Draft a short agenda  [Tab]").foregroundStyle(Color.muted)
                }
            } else {
                Text(cursor).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 5)
            }
            element("session-hud", alternative: border + "\n" + footer) {
                HStack { Rule(); if !starting { Text("44% left") } }
                Text(starting ? "░░░░░░ 0% │ ~/projects" : "█░░░░░ 12% 32k/272k │ ~/projects")
            }
        }
    }

    private func enabled(_ id: String) -> Bool {
        guard let item = setup.feature(id) else { return false }
        return comparing ? item.bundleEnabled : item.enabled
    }

    @ViewBuilder private func element<V: View>(_ id: String, alternative: String? = nil, anchor: Bool = true,
                                              always: Bool = false, @ViewBuilder content: () -> V) -> some View {
        let item = setup.feature(id)
        let present = enabled(id)
        if item != nil && (present || always || alternative != nil) {
            Button {
                selected = id
                inspecting = id
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    if present || always { content() }
                    else if let alternative { Text(alternative).foregroundStyle(Color.muted) }
                }.padding(.horizontal, 5).padding(.vertical, scene == .working ? 3 : 5)
                    .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    .background(Color.action.opacity(present && focus == id ? 0.09 : 0), in: .rect(cornerRadius: 5))
                    .overlay { RoundedRectangle(cornerRadius: 5).strokeBorder(present && focus == id ? Color.action : .clear) }
            }.buttonStyle(.plain).multilineTextAlignment(.leading)
                .id(anchor ? id : "editor-border")
                .accessibilityLabel("Inspect \(item?.description.0 ?? id)")
                .anchorPreference(key: InspectedRegion.self, value: .bounds) { anchor && inspecting == id ? $0 : nil }
                .onHover { inside in
                    if inside { overTerminal = id } else if overTerminal == id { overTerminal = nil }
                }
        }
    }
}
