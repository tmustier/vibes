import Foundation
import Observation

enum VerificationState: Equatable {
    case unchecked, checking, checkingChangedSettings, passed, warnings([String]), failed(String), invalidated

    var checking: Bool { self == .checking || self == .checkingChangedSettings }
    var passed: Bool {
        switch self {
        case .passed, .warnings: true
        default: false
        }
    }
    var title: String {
        switch self {
        case .unchecked, .invalidated: "Look for missing tools and conflicts."
        case .checking, .checkingChangedSettings: "Checking Pi…"
        case .passed: "Pi starts correctly"
        case .warnings: "Pi started with warnings"
        case .failed: "Pi reported a problem"
        }
    }
}

@MainActor @Observable final class StartupCheck {
    private(set) var state: VerificationState = .unchecked

    func invalidate() {
        if state.checking { state = .checkingChangedSettings }
        else if state != .unchecked { state = .invalidated }
    }

    func run(_ command: () async throws -> Data) async {
        guard !state.checking else { return }
        state = .checking
        let outcome: VerificationState
        do {
            let data = try await command()
            let warnings = String(decoding: data, as: UTF8.self).split(separator: "\n")
                .compactMap { line in
                    line.hasPrefix("WARNING:") ? line.dropFirst("WARNING:".count).trimmingCharacters(in: .whitespaces) : nil
                }
            outcome = warnings.isEmpty ? .passed : .warnings(warnings)
        } catch {
            outcome = .failed(error.localizedDescription)
        }
        state = state == .checking ? outcome : .invalidated
    }
}
