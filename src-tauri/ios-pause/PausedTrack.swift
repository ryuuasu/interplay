import ActivityKit
import AppIntents
import Foundation

@available(iOS 16.2, *)
struct PausedTrack: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        let title: String
        let artist: String
    }
}

@available(iOS 17, *)
struct PauseCardAction: LiveActivityIntent {
    static var title: LocalizedStringResource = "Управление воспроизведением"
    static var isDiscoverable: Bool { false }
    @Parameter(title: "Действие") var command: String

    init() {}
    init(_ command: String) { self.command = command }

    @MainActor
    func perform() async throws -> some IntentResult {
        // LiveActivityIntent runs in the host app, alongside the WebView.
        NotificationCenter.default.post(name: Notification.Name("INTERPLAYPauseCardAction"), object: command)
        return .result()
    }
}
