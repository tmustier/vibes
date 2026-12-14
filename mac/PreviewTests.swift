@MainActor func testPreviewPlayer() {
    let browser = BrowserState()
    var timeline: [TerminalSample.Frame] = []
    let player = PreviewPlayer(browser: browser) { timeline }

    player.show(.working, reduceMotion: false)
    assert(player.frame == nil && player.nextTick == nil)
    timeline = (0..<4).map {
        .init(reads: [], reading: false, steering: false, followUp: false, notice: false, pace: nil, reply: "frame \($0)")
    }
    player.timelineChanged()
    assert(player.last == 3 && player.frame?.reply == "frame 0")
    let first = player.nextTick!
    player.replay()
    player.advance(first)
    assert(player.second == 0)
    player.advance(player.nextTick!)
    assert(player.frame?.reply == "frame 1")

    let interrupted = player.nextTick!
    browser.previewQuery = "other"
    player.inspect("session-hud")
    assert(browser.previewQuery.isEmpty && browser.selections[.appearance] == "session-hud")
    assert(player.inspecting == "session-hud" && player.second == 1 && player.nextTick == nil)
    player.activate("session-hud")
    player.advance(interrupted)
    assert(player.inspecting == nil && player.second == 1 && player.nextTick != nil)
    player.togglePlayback()
    player.inspect("session-hud")
    let closedInspector = player.escape()
    assert(closedInspector && player.inspecting == nil && player.second == 1 && player.nextTick == nil)
    assert(browser.selections[.appearance] == "session-hud")
    let clearedSelection = player.escape()
    assert(clearedSelection && browser.selections[.appearance] == nil)
    assert(!player.escape())
    player.togglePlayback()
    player.advance(player.nextTick!)
    player.advance(player.nextTick!)
    assert(player.frame?.reply == "frame 3" && player.nextTick == nil)

    player.replay()
    let playing = player.nextTick!
    player.highlight("traceline")
    player.advance(playing)
    assert(player.second == player.last && player.nextTick == nil)
    player.activate("cachemire")
    assert(browser.previewPhase == .finished && player.inspecting == "cachemire" && player.frame == nil)
    player.activate("whimsical")
    assert(browser.previewPhase == .working && player.inspecting == "whimsical" && player.second == player.last)
    player.replay()
    assert(browser.selections[.appearance] == nil && player.inspecting == nil && player.second == 0 && player.nextTick != nil)

    player.show(.working, reduceMotion: true)
    assert(player.second == player.last && player.nextTick == nil)
    player.replay()
    player.advance(player.nextTick!)
    let beforeStop = player.nextTick!
    player.inspect("whimsical")
    player.togglePlayback()
    assert(!player.playing && player.second == 1 && player.nextTick == nil)
    player.togglePlayback()
    assert(player.playing && player.nextTick == nil)
    player.reduceMotionChanged(true)
    assert(player.inspecting == "whimsical" && player.second == player.last)
    player.dismissInspector()
    player.advance(beforeStop)
    assert(player.second == player.last && player.nextTick == nil)

    let hud = Feature(id: "session-hud", choice: .off, defaultEnabled: true, bundleEnabled: true, replacedByHarness: false)
    player.inspect(hud.id)
    player.featuresChanged([hud])
    assert(player.inspecting == nil)
    assert(!player.comparing && !player.enabled(hud))
    player.optionDown = true
    assert(player.comparing && player.enabled(hud))
    player.defaultsPinned = true
    player.optionDown = false
    assert(player.comparing && player.enabled(hud))

    player.replay()
    let pending = player.nextTick!
    player.inspect(hud.id)
    player.optionDown = true
    player.disappear()
    player.advance(pending)
    assert(player.inspecting == nil && player.comparing)
    assert(player.second == player.last && player.nextTick == nil)
    assert(browser.previewPhase == .working && browser.selections[.appearance] == hud.id)
    player.defaultsPinned = false
    assert(!player.comparing && !player.enabled(hud))
}
