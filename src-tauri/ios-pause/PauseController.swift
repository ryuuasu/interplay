import ActivityKit
import UIKit

@objc(IPXPauseBridge)
@MainActor
final class PauseBridge: NSObject {
    @objc(syncTitle:artist:paused:)
    static func sync(title: String, artist: String, paused: Bool) {
        guard #available(iOS 16.2, *) else { return }
        // Older versions created a second player on the lock screen.
        // Keep only the system Now Playing card and dismiss any stale activity.
        for activity in Activity<PausedTrack>.activities {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }
}
