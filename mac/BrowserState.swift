import Combine
import Observation

enum Page: String, CaseIterable {
    case overview = "Overview", appearance = "Interface", capabilities = "Capabilities"
    case extensions = "Extensions"
    case skills = "Skills & Prompts"
    case mainAgent = "Main agent", delegation = "Delegation", autonomy = "Autonomy"
    case models = "Models", shortcuts = "Shortcuts", system = "System"
    case features = "All features", maintenance = "Maintenance", accounts = "Accounts"
    private static let digits: [Page: Character] = [
        .overview: "1", .appearance: "2", .capabilities: "3", .skills: "4",
        .shortcuts: "6", .models: "7", .system: "8", .features: "9", .maintenance: "0"
    ]
    var isAgent: Bool { self == .mainAgent || self == .delegation || self == .autonomy }
    func shortcut(lastAgent: Page) -> Character? { self == lastAgent ? "5" : Self.digits[self] }

    var searchable: Bool {
        self != .overview && self != .maintenance && self != .accounts && self != .delegation && self != .autonomy
    }

    var icon: String {
        switch self {
        case .overview: "house"
        case .appearance: "rectangle.and.pencil.and.ellipsis"
        case .capabilities: "square.grid.2x2"
        case .extensions: "puzzlepiece.extension"
        case .skills: "books.vertical"
        case .shortcuts: "keyboard"
        case .system: "gearshape"
        case .mainAgent: "person"
        case .delegation: "person.2"
        case .autonomy: "clock.arrow.circlepath"
        case .models: "cpu"
        case .features: "switch.2"
        case .maintenance: "wrench.and.screwdriver"
        case .accounts: "person.crop.circle"
        }
    }
}

struct BrowserRow: Identifiable {
    let id: String
    let title: String
    let help: String
    let feature: Feature?
    var status: Bool?
    var symbol: String?
    var subtitle: String?
}

struct BrowserSection: Identifiable {
    let title: String
    let rows: [BrowserRow]
    var action: BrowserRow?
    var items: [BrowserRow] { action.map { rows + [$0] } ?? rows }
    var id: String { title }
}

struct BrowserRows {
    let ids: [String]
    let current: BrowserRow?

    init(_ sections: [BrowserSection], selected: String?, preferred: String? = nil) {
        let rows = sections.flatMap(\.items)
        ids = rows.map(\.id)
        current = rows.first { $0.id == selected } ?? rows.first { $0.id == preferred } ?? rows.first
    }
}

@MainActor final class Selections {
    @Observable final class Selection { var id: String? }
    private let items = Dictionary(uniqueKeysWithValues: Page.allCases.map { ($0, Selection()) })

    subscript(page: Page) -> String? {
        get { items[page]!.id }
        set { items[page]!.id = newValue }
    }
}

@MainActor @Observable final class BrowserState {
    var page: Page = .overview {
        didSet {
            if page != .skills { libraryLink = nil }
            if page.isAgent { lastAgent = page }
        }
    }
    private(set) var libraryLink: LibraryLink?
    let selections = Selections()
    private let findTarget = PassthroughSubject<Page, Never>()

    private(set) var lastAgent: Page = .mainAgent
    private(set) var history: [Page] = []

    func navigate(to destination: Page, linked: Bool = false) {
        if linked { history.append(page) } else { history.removeAll() }
        page = destination
    }

    func back() {
        if let previous = history.popLast() { page = previous }
    }

    var previewPhase: Phase = .startup
    var previewQuery = ""
    var modelQuery = ""
    var librarySource: LibrarySource = .all
    var libraryQuery = ""
    var extensionSource: LibrarySource = .all
    var extensionQuery = ""
    var featureQuery = ""
    var personalOnly = false

    func findInVisiblePage() { findTarget.send(page) }

    func findRequests(for page: Page) -> some Publisher<Page, Never> {
        findTarget.filter { $0 == page }
    }

    enum EscapeAction { case clearSearch, focusList, clearFilters, page }

    static func escape(searching: Bool, query: String, listFocused: Bool, filtered: Bool) -> EscapeAction {
        if searching || !query.isEmpty { return .clearSearch }
        if !listFocused { return .focusList }
        if filtered { return .clearFilters }
        return .page
    }

    func openFeature(_ feature: Feature) {
        let group = feature.group
        if group == .appearance {
            previewQuery = ""
            previewPhase = Phase.showing(feature.id, in: previewPhase)
        } else if group == .models {
            modelQuery = ""
        }
        selections[group] = feature.id
        navigate(to: group, linked: true)
    }

    func browse(_ kind: LibraryKind, name: String? = nil) {
        history.removeAll()
        libraryQuery = ""
        librarySource = .all
        selections[.skills] = nil
        libraryLink = LibraryLink(kind: kind, name: name)
        page = .skills
    }

    func follow(_ link: LibraryLink, in data: LibraryData) {
        guard libraryLink?.id == link.id else { return }
        selections[.skills] = data.target(link)
    }

    func backToStartup() {
        page = .appearance
    }
}
