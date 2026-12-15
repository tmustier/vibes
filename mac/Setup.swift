import AppKit
import Observation

@MainActor @Observable final class Setup {
    let installation: Installation
    let browser = BrowserState()
    let drafts = DraftGuard()
    let instructions: InstructionWorkspace
    let startup = StartupCheck()
    let featureStore: FeatureStore
    let modelStore: ModelStore
    let refreshes: RefreshCoordinator
    private(set) var installationState: InstallationState
    private(set) var update: Update?
    var launchError: String?
    private(set) var updating = false
    private(set) var updateMessage: String?

    var canUpdate: Bool {
        installed && !updating && !checking && !featureStore.hasUnsavedChanges &&
            !modelStore.saving && refreshes.scan != .scanning
    }

    func updateNow() async {
        guard canUpdate, drafts.mayLeave() else { return }
        updating = true
        defer { updating = false }
        startup.invalidate()
        do {
            let result = try await installation.run([
                "HOME=" + installation.home.path, "VIBES_APP_PATH=" + Bundle.main.bundleURL.path,
                installation.script.path, "update"
            ])
            updateMessage = String(decoding: result, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        } catch {
            updateMessage = error.localizedDescription.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        await refresh()
        await modelStore.refresh()
        refreshes.recheck()
    }

    init(directory: URL = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".pi/agent", directoryHint: .isDirectory)) {
        let installation = Installation(directory: directory)
        self.installation = installation
        instructions = InstructionWorkspace(directory: directory)
        installationState = installation.state
        update = installation.update
        featureStore = FeatureStore(installation, invalidate: startup.invalidate)
        modelStore = ModelStore(installation: installation)
        refreshes = RefreshCoordinator(installation)
    }

    var page: Page {
        get { browser.page }
        set {
            guard !updating, newValue != page, drafts.mayLeave() else { return }
            browser.navigate(to: newValue)
        }
    }

    func follow(_ page: Page, prepare: () -> Void = {}) {
        guard drafts.mayLeave() else { return }
        prepare()
        browser.navigate(to: page, linked: true)
    }

    func back() {
        if !updating, drafts.mayLeave() { browser.back() }
    }
    var installed: Bool { installationState == .installed || installationState == .connect }
    var onboarding: Bool { installationState != .installed }

    func skipConnection() {
        guard installationState == .connect else { return }
        do {
            try installation.skipConnection()
            installationState = installation.state
        } catch { launchError = error.localizedDescription }
    }

    var verification: VerificationState { startup.state }
    var checking: Bool { verification.checking }
    var features: [Feature] { featureStore.rows }
    func feature(_ id: String) -> Feature? { features.first { $0.id == id } }

    func toggle(_ id: String) {
        guard let feature = feature(id) else { return }
        set(feature, feature.choice(for: !feature.enabled))
    }

    func set(_ feature: Feature, _ choice: Feature.Choice) {
        guard !checking else { return }
        featureStore.set(feature.id, choice)
    }

    func check() async {
        guard !updating, !featureStore.hasUnsavedChanges else { return }
        await startup.run { try await installation.run([installation.script.path, "check"]) }
    }

    func refresh(retry: Bool = false) async {
        installationState = installation.state
        let latest = installation.update
        if !updating && latest?.finishedAt != update?.finishedAt { updateMessage = nil }
        update = latest
        guard installed else {
            startup.invalidate()
            page = .overview
            featureStore.reset()
            refreshes.reset()
            return
        }
        await featureStore.refresh(retry: retry)
    }

    var library: LibraryData? { refreshes.library.value }
    var tools: LocalTools? { refreshes.tools }
    var preview: TerminalSample? { refreshes.preview.value }
    var sample: [String: String] { preview?.text ?? [:] }

    var libraryError: String? { refreshes.library.error }

    func previewInputs(light: Bool) -> PreviewInputs? {
        guard installed, modelStore.settings != nil || modelStore.error != nil, library != nil || libraryError != nil else { return nil }
        return PreviewInputs(light: light, models: modelStore.settings, library: library, update: update?.finishedAt)
    }

    func scan() async {
        if let added = await refreshes.loadLibrary(scanFirst: true), page == .extensions {
            browser.extensionQuery = ""
            browser.extensionSource = .added
            browser.selections[.extensions] = added.id
        }
    }

    @discardableResult func open(_ command: String) -> Bool {
        let url = Bundle.main.resourceURL!.appending(path: command + ".command")
        guard NSWorkspace.shared.open(url) else {
            launchError = "Could not open \(command) in Terminal."
            return false
        }
        return true
    }
}
