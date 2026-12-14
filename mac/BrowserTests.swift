import Observation

@MainActor func testBrowserState() {
    let browser = BrowserState()
    browser.selections[.features] = "third"
    withObservationTracking {
        _ = browser.selections[.features]
    } onChange: {
        assertionFailure("Another page invalidated the feature selection")
    }
    browser.selections[.autonomy] = "wake"
    assert(browser.lastAgent == .mainAgent)
    browser.navigate(to: .autonomy)
    browser.navigate(to: .mainAgent, linked: true)
    browser.navigate(to: .models, linked: true)
    browser.back()
    assert(browser.page == .mainAgent && browser.history == [.autonomy])
    browser.back()
    assert(browser.page == .autonomy && browser.history.isEmpty)
    browser.navigate(to: .overview)
    assert(Page.autonomy.shortcut(lastAgent: browser.lastAgent) == "5")
    assert(Page.mainAgent.shortcut(lastAgent: browser.lastAgent) == nil)

    func row(_ id: String) -> BrowserRow { BrowserRow(id: id, title: id, help: "", feature: nil) }
    let first = BrowserSection(title: "First", rows: [row("first"), row("second")])
    let last = BrowserSection(title: "Last", rows: [row("third")])
    func visible(_ sections: [BrowserSection]) -> BrowserRows {
        BrowserRows(sections, selected: browser.selections[.features], preferred: "second")
    }
    assert(visible([]).current == nil)
    assert(visible([first]).current?.id == "second")
    assert(BrowserRows([first], selected: nil).current?.id == "first")
    let restored = visible([first, last])
    assert(restored.current?.id == "third")
    assert(restored.ids.moving(from: restored.current?.id, backwards: true) == "second")

    assert(BrowserState.escape(searching: true, query: "", listFocused: false, filtered: true) == .clearSearch)
    assert(BrowserState.escape(searching: false, query: "abc", listFocused: true, filtered: true) == .clearSearch)
    assert(BrowserState.escape(searching: false, query: "", listFocused: false, filtered: true) == .focusList)
    assert(BrowserState.escape(searching: false, query: "", listFocused: true, filtered: true) == .clearFilters)
    assert(BrowserState.escape(searching: false, query: "", listFocused: true, filtered: false) == .page)

    let prompt = LibraryItem(name: "/check", description: "", source: "Vibes", path: nil, feature: nil,
                             hint: nil, example: nil, loaded: true, inContext: nil)
    let data = LibraryData(snapshot: nil, items: [prompt], extensions: [])
    browser.extensionSource = .vibes
    browser.extensionQuery = "demo"
    browser.browse(.prompts, name: prompt.name)
    let link = browser.libraryLink!
    assert(browser.extensionSource == .vibes && browser.extensionQuery == "demo")
    browser.follow(link, in: data)
    assert(browser.selections[.skills] == prompt.id)

    browser.browse(.prompts, name: prompt.name)
    let repeated = browser.libraryLink!
    browser.follow(link, in: data)
    assert(browser.selections[.skills] == nil)
    browser.follow(repeated, in: data)
    assert(browser.selections[.skills] == prompt.id)
    browser.backToStartup()
    browser.selections[.skills] = "another"
    browser.follow(repeated, in: data)
    assert(browser.selections[.skills] == "another")
}
