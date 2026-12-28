import ActivityKit
import SwiftUI
import WidgetKit

private struct Transport: View {
    var body: some View {
        if #available(iOS 17, *) {
            HStack(spacing: 16) {
                Button(intent: PauseCardAction("prev")) {
                    Image(systemName: "backward.end.fill").frame(width: 44, height: 44)
                }.accessibilityLabel("Предыдущий трек")
                Button(intent: PauseCardAction("play")) {
                    Image(systemName: "play.fill").frame(width: 44, height: 44)
                }.accessibilityLabel("Продолжить")
                Button(intent: PauseCardAction("next")) {
                    Image(systemName: "forward.end.fill").frame(width: 44, height: 44)
                }.accessibilityLabel("Следующий трек")
            }.buttonStyle(.plain).font(.title2)
        } else {
            Label("На паузе", systemImage: "pause.fill").font(.caption)
        }
    }
}

@main
struct PauseWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PausedTrack.self) { context in
            VStack(spacing: 6) {
                Text(context.state.title).font(.headline).lineLimit(1)
                Text(context.state.artist).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                Transport()
            }.frame(maxWidth: .infinity).padding(12)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: "pause.fill").foregroundStyle(.mint)
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack {
                        Text(context.state.title).font(.headline).lineLimit(1)
                        Text(context.state.artist).foregroundStyle(.secondary).font(.caption).lineLimit(1)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) { Transport() }
            } compactLeading: {
                Image(systemName: "pause.fill").foregroundStyle(.mint)
            } compactTrailing: {
                Text(context.state.title).font(.caption2).lineLimit(1).frame(maxWidth: 64)
            } minimal: {
                Image(systemName: "pause.fill").foregroundStyle(.mint)
            }
        }
    }
}
