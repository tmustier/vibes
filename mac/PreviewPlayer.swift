import Observation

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

@MainActor @Observable final class PreviewPlayer {
    private enum Playback {
        case still, playing(Int), paused(Int)
    }

    private let browser: BrowserState
    private let timeline: () -> [TerminalSample.Frame]
    var showExtensions = false
    var defaultsPinned = false
    var optionDown = false
    var comparing: Bool { defaultsPinned || optionDown }

    init(browser: BrowserState, timeline: @escaping () -> [TerminalSample.Frame]) {
        self.browser = browser
        self.timeline = timeline
    }

    func enabled(_ item: Feature) -> Bool {
        comparing ? item.bundleEnabled : item.enabled
    }

    private var tickGeneration = 0
    private var playback = Playback.still { didSet { tickGeneration += 1 } }
    private(set) var inspecting: String? { didSet { tickGeneration += 1 } }
    var playing: Bool {
        if case .playing = playback { return true }
        return false
    }
    var last: Int { timeline().indices.last ?? 0 }
    var second: Int {
        switch playback {
        case .still: last
        case .playing(let second), .paused(let second): min(second, last)
        }
    }
    var frame: TerminalSample.Frame? {
        let frames = timeline()
        guard browser.previewPhase == .working, !frames.isEmpty else { return nil }
        return frames[second]
    }
    var nextTick: Int? {
        guard browser.previewPhase == .working, playing, inspecting == nil, second < last else { return nil }
        return tickGeneration
    }

    func advance(_ tick: Int) {
        guard tick == nextTick else { return }
        let next = second + 1
        playback = next < last ? .playing(next) : .still
    }

    func togglePlayback() {
        playback = playing ? .paused(second) : .playing(second)
    }

    func replay() {
        show(.working, reduceMotion: false)
    }

    func reduceMotionChanged(_ reduceMotion: Bool) {
        if reduceMotion { playback = .still }
    }

    func timelineChanged() {
        if second == last || !playing { playback = .still }
    }

    func show(_ stage: Phase, reduceMotion: Bool) {
        browser.previewPhase = stage
        browser.selections[.appearance] = nil
        showExtensions = false
        inspecting = nil
        playback = stage == .working && !reduceMotion ? .playing(0) : .still
    }

    func highlight(_ id: String) {
        browser.selections[.appearance] = id
        browser.previewPhase = Phase.showing(id, in: browser.previewPhase)
        showExtensions = false
        inspecting = nil
        playback = .still
    }

    func activate(_ id: String) {
        if inspecting == id { return dismissInspector() }
        highlight(id)
        inspecting = id
    }

    func inspect(_ id: String) {
        browser.previewQuery = ""
        browser.selections[.appearance] = id
        inspecting = id
    }

    func dismissInspector() {
        inspecting = nil
    }

    func featuresChanged(_ features: [Feature]) {
        if let inspecting, !features.contains(where: { $0.id == inspecting && $0.enabled }) { dismissInspector() }
    }

    func escape() -> Bool {
        if inspecting != nil { dismissInspector() }
        else if browser.selections[.appearance] != nil { browser.selections[.appearance] = nil }
        else { return false }
        return true
    }

    func disappear() {
        optionDown = false
        inspecting = nil
        playback = .still
    }
}
