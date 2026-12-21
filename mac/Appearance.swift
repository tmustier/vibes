import SwiftUI

struct TerminalSample: Decodable {
    struct Block: Decodable {
        struct Tint: Decodable {
            let value: Color
            init(from decoder: Decoder) throws {
                var rgb = try decoder.unkeyedContainer()
                value = try Color(red: rgb.decode(Double.self) / 255, green: rgb.decode(Double.self) / 255,
                                  blue: rgb.decode(Double.self) / 255)
            }
        }
        struct Run: Decodable { let text: String; let color, fill: Tint? }
        let runs: [Run]
        let background: Tint?

        var logo: some View {
            Canvas { context, size in
                let cell = size.width / 4
                var x = 0, y = 0
                for run in runs {
                    for glyph in run.text {
                        if glyph == "\n" { x = 0; y += 2; continue }
                        var rect = CGRect(x: CGFloat(x) * cell, y: CGFloat(y) * cell, width: cell, height: cell * 2)
                        if let fill = run.fill { context.fill(Path(rect), with: .color(fill.value)) }
                        if glyph != " ", let ink = run.color {
                            if glyph == "▀" { rect.size.height = cell }
                            context.fill(Path(rect), with: .color(ink.value))
                        }
                        x += 1
                    }
                }
            }.frame(width: 32, height: 32).accessibilityLabel("Pi")
        }

        var view: some View {
            let text = runs.reduce(into: AttributedString()) { result, run in
                var part = AttributedString(run.text)
                part.foregroundColor = run.color?.value
                result.append(part)
            }
            return Text(text).frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, background == nil ? 0 : 12)
                .background(background?.value ?? .clear)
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

private struct InspectedRegion: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        if let next = nextValue() { value = next }
    }
}

struct Appearance: View {
    @Environment(Setup.self) var setup
    static let previewIDs = Page.appearance.ids + ["queue-steer", "you-should-know"]

    var body: some View {
        PreviewBrowser(player: PreviewPlayer(browser: setup.browser) { setup.preview?.timeline ?? [] })
    }
}

private struct PreviewBrowser: View {
    @State var player: PreviewPlayer
    @FocusState private var listFocused: Bool
    @FocusState private var defaultsFocused: Bool
    @State private var overTerminal: String?
    @State private var monitor: Any?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @Environment(Setup.self) private var setup
    private var scene: Phase { setup.browser.previewPhase }
    private var selected: String? { setup.browser.selections[.appearance] }
    private var frame: TerminalSample.Frame? { player.frame }

    private func show(_ stage: Phase) {
        player.show(stage, reduceMotion: reduceMotion)
    }

    var body: some View {
        @Bindable var browser = setup.browser
        let tick = player.nextTick
        let sections = setup.browserSections(on: .appearance, query: browser.previewQuery)
        BrowserPage(page: .appearance, sections: sections, query: $browser.previewQuery, list: $listFocused,
                    comparing: player.comparing, select: player.highlight, horizontal: { _, backwards in
                        if let next = Phase.allCases.moving(from: scene, backwards: backwards), next != scene {
                            show(next)
                        }
                    }, cycle: { show(scene.adjacent(backwards: $0)) }, escape: {
                        if !player.escape() { defaultsFocused = true }
                        return true
                    }, activate: player.activate) {
            EmptyView()
        } detail: { row in
            if let item = row.feature {
                VStack(alignment: .leading, spacing: 12) {
                    DetailHeader(title: item.description.title, feature: item, metadata: item.metadata,
                                 summary: item.description.summary, comparing: player.comparing)
                        .id(item.id)
                        .onChange(of: item.enabled) { player.highlight(item.id) }
                    HStack {
                        ChoiceBar(choices: Phase.allCases, selection: scene, title: { $0.rawValue }) {
                            show($0)
                            listFocused = true
                        }
                        Spacer(minLength: 4)
                        Button { player.defaultsPinned.toggle() } label: {
                            Label(player.defaultsPinned ? "My settings" : "Defaults", systemImage: "rectangle.split.2x1")
                        }.buttonStyle(KeyButton()).focused($defaultsFocused).help("Compare without saving. You can also hold Option.")
                    }
                    terminal
                }.padding(.trailing, 8)
            }
        }
        .onChange(of: browser.previewQuery) {
            if !browser.previewQuery.isEmpty, let first = sections.first?.rows.first { player.highlight(first.id) }
        }
        .onChange(of: player.last) { player.timelineChanged() }
        .onChange(of: reduceMotion) { player.reduceMotionChanged(reduceMotion) }
        .task(id: tick) {
            guard let tick else { return }
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            player.advance(tick)
        }
        .onChange(of: setup.features) { player.featuresChanged(setup.features) }
        .onAppear {
            guard monitor == nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { [weak player = player] event in
                player?.optionDown = event.modifierFlags.contains(.option)
                return event
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in
            player.optionDown = false
        }
        .onDisappear {
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
            overTerminal = nil
            player.disappear()
        }
    }

    private var playback: some View {
        HStack(spacing: 12) {
            Text("\(player.second)s / \(player.last)s").monospacedDigit().foregroundStyle(Color.muted)
            if player.second < player.last {
                Button(action: player.togglePlayback) {
                    Label(player.playing ? "Pause" : "Play", systemImage: player.playing ? "pause.fill" : "play.fill")
                }.buttonStyle(KeyButton())
            }
            Button(action: player.replay) {
                Label("Replay", systemImage: "arrow.counterclockwise")
            }.buttonStyle(KeyButton())
        }.buttonStyle(.plain).foregroundStyle(Color.action)
    }

    private var terminal: some View {
        let hasPlayback = scene == .working && player.last > 0
        return VStack(spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "terminal")
                Text(hasPlayback ? "pi · Sample session" : "pi").lineLimit(1)
                Spacer()
                if hasPlayback {
                    playback
                } else if scene == .startup, let date = setup.sample["snapshot"] {
                    Text("Resources · " + date).foregroundStyle(Color.muted)
                        .help("Global startup inventory from the last refresh or update. Project resources are not included.")
                } else {
                    Text(player.comparing ? "Vibes defaults" : "Sample session").foregroundStyle(Color.muted)
                }
            }.font(.callout).padding(12)
            Rule()
            GeometryReader { geometry in
                VStack(spacing: 4) {
                    conversation
                    editor.fixedSize(horizontal: false, vertical: true)
                }
                .padding(12)
                .font(.system(size: min(14, max(10, (geometry.size.width - 40) / 33)), design: .monospaced))
                .lineSpacing(3)
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.15), value: setup.features)
            }
        }.panel(.shell)
        // An NSPopover can crash AppKit when toggling its anchor causes the terminal to reflow.
        .overlayPreferenceValue(InspectedRegion.self) { anchor in
            if let id = player.inspecting, let item = setup.feature(id) {
                GeometryReader { proxy in
                    let center = proxy.size.height / 2
                    let y = anchor.map { anchor in
                        let rect = proxy[anchor]
                        return rect.midY > center ? max(76, rect.minY - 76) : min(proxy.size.height - 76, rect.maxY + 76)
                    } ?? center
                    Color.clear.contentShape(Rectangle()).onTapGesture { player.dismissInspector() }
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text(item.description.title).fontWeight(.semibold)
                            Spacer()
                            if !player.comparing { FeatureSwitch(feature: item) }
                            Button(action: player.dismissInspector) { Image(systemName: "xmark.circle.fill") }
                                .buttonStyle(.plain).accessibilityLabel("Close inspector").keyboardShortcut(.cancelAction)
                        }
                        Text(item.description.summary).foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true)
                        if player.comparing { Text("Vibes defaults · preview only") }
                    }.padding(14).frame(width: 310)
                        .panel()
                        .shadow(color: .black.opacity(0.25), radius: 12, y: 5)
                        .position(x: proxy.size.width / 2, y: y)
                }
            }
        }
    }

    private var conversation: some View {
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
                        if scene == .working && frame?.steering != false {
                            variant("queue-steer") { enabled in
                                let key = (enabled ? "queue" : "pending") + (frame?.followUp == false ? "-steer" : "")
                                if let block = setup.preview?.blocks[key] {
                                    block.view.lineSpacing(0)
                                        .font(.system(size: min(13, (available.size.width - 16) / 42), design: .monospaced))
                                } else {
                                    Text("Steering: Focus on the prototype.\nFollow-up: Draft an agenda afterwards.")
                                }
                            }
                        }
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
                .onChange(of: player.second) {
                    guard scene == .working, selected == nil else { return }
                    if player.second == 0 { proxy.scrollTo("question", anchor: .top) }
                    else if frame?.steering == true { proxy.scrollTo("queue-steer", anchor: .bottom) }
                }
            }
        }
    }

    private func resourceNames(_ category: LibraryKind, _ items: [TerminalSample.Resource], count: Int) -> some View {
        HStack(spacing: 6) {
            ForEach(items.prefix(count), id: \.name) { item in
                Button { setup.browser.browse(category, name: item.name) } label: {
                    Text(item.name).underline(color: Color.muted.opacity(0.6))
                }.buttonStyle(KeyButton()).help(item.description.isEmpty ? item.name : item.description)
            }
            if items.count > count {
                Button { setup.browser.browse(category) } label: {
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
            if let scope = setup.sample["scope"], !scope.isEmpty {
                Button {
                    setup.browser.modelQuery = ""
                    setup.browser.selections[.models] = nil
                    setup.page = .models
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(scope).lineLimit(2).foregroundStyle(Color.ink)
                        Image(systemName: "pencil").foregroundStyle(Color.action)
                    }
                }.buttonStyle(KeyButton()).buttonStyle(.plain).help("Edit scoped models")
            }
            VStack(alignment: .leading, spacing: 6) {
                if let names = setup.sample["Context"], !names.isEmpty {
                    HStack {
                        Text("[Context]").foregroundStyle(Color.action)
                        Text(names).lineLimit(1).help(names)
                    }
                }
                ForEach([LibraryKind.skills, .prompts], id: \.self) { category in
                    if let items = setup.preview?.resources[category.rawValue], !items.isEmpty {
                        // agent-default (not a user rule): 2026-12-12. Show up to two names if they fit.
                        HStack(spacing: 8) {
                            Text("[\(category.rawValue)]").foregroundStyle(Color.action)
                            ViewThatFits(in: .horizontal) {
                                resourceNames(category, items, count: 2)
                                resourceNames(category, items, count: 1)
                                resourceNames(category, items, count: 0)
                            }
                        }
                    }
                }
                if let extensions = setup.preview?.resources["Extensions"], !extensions.isEmpty {
                    Button { player.showExtensions.toggle() } label: {
                        HStack {
                            Text("[Extensions]").foregroundStyle(Color.action)
                            Text("\(extensions.count) loaded")
                            Image(systemName: player.showExtensions ? "chevron.down" : "chevron.right").font(.caption)
                        }
                    }.buttonStyle(KeyButton()).buttonStyle(.plain)
                    if player.showExtensions { Text(extensions.map(\.name).joined(separator: ", ")).textSelection(.enabled) }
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
        variant("traceline") { compact in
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
        variant("whimsical") { playful in
            let message = playful ? setup.sample["whimsical"] ?? "⠋ Vibing..." : setup.sample["working"] ?? "⠋ Working"
            let color = playful ? Color.action : Color.muted
            if player.nextTick != nil, !reduceMotion, let spinner = setup.preview?.spinner, !spinner.frames.isEmpty {
                TimelineView(.periodic(from: .now, by: spinner.interval)) { tick in
                    let index = Int(tick.date.timeIntervalSinceReferenceDate / spinner.interval) % spinner.frames.count
                    Text(spinner.frames[index] + message.dropFirst()).accessibilityLabel(String(message.dropFirst()))
                }.foregroundStyle(color)
            } else {
                Text(message).foregroundStyle(color)
            }
        }.fixedSize()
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
                variant("session-hud", anchor: false) { enabled in
                    HStack { Rule().frame(height: 1); if enabled { Text(hud).fixedSize() } }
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

    private func element<V: View>(_ id: String, alternative: String? = nil, @ViewBuilder content: () -> V) -> some View {
        variant(id, showDisabled: alternative != nil) { enabled in
            if enabled { content() }
            else if let alternative { Text(alternative).foregroundStyle(Color.muted) }
        }
    }

    @ViewBuilder private func variant<V: View>(_ id: String, anchor: Bool = true, showDisabled: Bool = true,
                                              @ViewBuilder content: (Bool) -> V) -> some View {
        if let item = setup.feature(id) {
            let enabled = player.enabled(item)
            let focused = enabled && (overTerminal ?? selected) == id
            if enabled || showDisabled {
                Button { player.inspect(id) } label: {
                    VStack(alignment: .leading, spacing: 4) { content(enabled) }
                        .padding(.horizontal, 5).padding(.vertical, scene == .working ? 3 : 5)
                        .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        .background(Color.action.opacity(focused ? 0.09 : 0), in: .rect(cornerRadius: 5))
                        .overlay { RoundedRectangle(cornerRadius: 5).strokeBorder(focused ? Color.action : .clear) }
                }.buttonStyle(.plain).multilineTextAlignment(.leading)
                    .id(anchor ? id : "editor-border")
                    .accessibilityLabel("Inspect \(item.description.title)")
                    .anchorPreference(key: InspectedRegion.self, value: .bounds) { anchor && player.inspecting == id ? $0 : nil }
                    .onHover { inside in
                        if inside { overTerminal = id } else if overTerminal == id { overTerminal = nil }
                    }
            }
        }
    }
}
