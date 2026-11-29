import WidgetKit
import SwiftUI

// Moon: tonight's phase as it should look (mirrored south of the equator), how much is lit,
// and moonrise/moonset for the app's location. Works offline: it's all worked out on the
// phone. Home screen: small. Lock screen: circular, rectangular, inline.

struct MoonEntry: TimelineEntry {
    let date: Date
    let location: SkyLocation
    let timeZone: TimeZone
}

struct MoonProvider: TimelineProvider {
    private func current() -> (SkyLocation, TimeZone) {
        let shared = SharedStore.read()
        let tz = shared?.timezone.flatMap(TimeZone.init(identifier:))
            ?? TimeZone(identifier: "America/Phoenix") ?? .current
        return (shared?.location ?? WeatherState.phoenix, tz)
    }

    func placeholder(in context: Context) -> MoonEntry {
        MoonEntry(date: Date(), location: WeatherState.phoenix, timeZone: TimeZone(identifier: "America/Phoenix") ?? .current)
    }

    func getSnapshot(in context: Context, completion: @escaping (MoonEntry) -> Void) {
        let (l, tz) = current()
        completion(MoonEntry(date: Date(), location: l, timeZone: tz))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<MoonEntry>) -> Void) {
        let (l, tz) = current(), now = Date()
        // Every 2 hours for a day: the phase barely moves, but rise and set roll over.
        let entries = (0..<12).map { MoonEntry(date: now.addingTimeInterval(Double($0) * 7200), location: l, timeZone: tz) }
        completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(12 * 3600))))
    }
}

struct MoonWidget: Widget {
    let kind = "SkylineMoon"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: MoonProvider()) { entry in
            MoonWidgetView(entry: entry)
                .widgetURL(URL(string: "skylineweather://moon"))
        }
        .configurationDisplayName("Moon")
        .description("Tonight's moon phase, how much is lit, and moonrise and moonset.")
        .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

/// The lit part of the moon's disk. phase: 0 new, 0.25 first quarter, 0.5 full, 0.75 last.
/// The outer edge runs down the lit side; the terminator comes back up as a half-ellipse.
struct MoonLit: Shape {
    var phase: Double
    var south = false

    func path(in rect: CGRect) -> Path {
        let r = min(rect.width, rect.height) / 2, cx = rect.midX, cy = rect.midY
        let p = (phase.truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1)
        let k = cos(2 * Double.pi * p)                  // 1 new … -1 full
        var side: Double = p < 0.5 ? 1 : -1             // waxing: lit on the right (north)
        if south { side = -side }
        var path = Path()
        if (1 - k) / 2 < 0.005 { return path }
        let n = 48
        for i in 0...n {                                // limb, top to bottom
            let t = Double.pi * Double(i) / Double(n)
            let pt = CGPoint(x: cx + side * r * sin(t), y: cy - r * cos(t))
            if i == 0 { path.move(to: pt) } else { path.addLine(to: pt) }
        }
        for i in stride(from: n, through: 0, by: -1) {  // terminator, bottom to top
            let t = Double.pi * Double(i) / Double(n)
            path.addLine(to: CGPoint(x: cx + side * k * r * sin(t), y: cy - r * cos(t)))
        }
        path.closeSubpath()
        return path
    }
}

struct MoonView: View {
    let phase: Double
    var south = false
    @Environment(\.widgetRenderingMode) var mode

    var body: some View {
        if mode == .fullColor {
            ZStack {
                Circle().fill(Color(hex: 0x2B2A2F)).overlay(Circle().stroke(Color(hex: 0x48444A), lineWidth: 0.5))
                MoonLit(phase: phase, south: south)
                    .fill(RadialGradient(colors: [Color(hex: 0xFBF6EA), Color(hex: 0xE4DCCB), Color(hex: 0xBDB3A1)],
                                         center: UnitPoint(x: 0.42, y: 0.38), startRadius: 0, endRadius: 60))
            }
        } else {
            // Lock screen and tinted widgets: shades of the system colour.
            ZStack {
                Circle().fill(.primary.opacity(0.22))
                MoonLit(phase: phase, south: south).fill(.primary)
            }
        }
    }
}

struct MoonWidgetView: View {
    @Environment(\.widgetFamily) var family
    let entry: MoonEntry

    var body: some View {
        let m = MoonMath.illumination(entry.date)
        let south = entry.location.lat < 0
        let pct = Int((m.fraction * 100).rounded())
        switch family {
        case .accessoryCircular:
            VStack(spacing: 1) {
                MoonView(phase: m.phase, south: south).frame(width: 30, height: 30)
                Text("\(pct)%").font(.caption2.weight(.semibold))
            }
            .containerBackground(.clear, for: .widget)
        case .accessoryInline:
            Text("\(MoonMath.phaseName(m.phase)) · \(pct)%")
                .containerBackground(.clear, for: .widget)
        case .accessoryRectangular:
            HStack(spacing: 8) {
                MoonView(phase: m.phase, south: south).frame(width: 36, height: 36)
                VStack(alignment: .leading, spacing: 0) {
                    Text(MoonMath.phaseName(m.phase)).font(.headline).lineLimit(1).widgetAccentable()
                    Text("\(pct)% lit").font(.caption)
                    Text(riseSetLine(compact: true)).font(.caption2).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .containerBackground(.clear, for: .widget)
        default:
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .top) {
                    MoonView(phase: m.phase, south: south).frame(width: 64, height: 64)
                    Spacer()
                    Text("\(pct)%").font(.system(size: 20, weight: .medium, design: .serif))
                }
                Spacer(minLength: 0)
                Text(MoonMath.phaseName(m.phase)).font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
                Text(riseSetLine(compact: false)).font(.caption2).opacity(0.85).lineLimit(2)
            }
            .foregroundStyle(.white)
            .containerBackground(for: .widget) {
                LinearGradient(colors: [Color(hex: 0x0D1B33), Color(hex: 0x26345C)], startPoint: .top, endPoint: .bottom)
            }
        }
    }

    /// The next moonrise and moonset from now, in the location's time zone.
    func riseSetLine(compact: Bool) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = entry.timeZone
        let start = cal.startOfDay(for: entry.date)
        let today = MoonMath.times(start: start, lat: entry.location.lat, lon: entry.location.lon)
        let tomorrow = MoonMath.times(start: start.addingTimeInterval(86400), lat: entry.location.lat, lon: entry.location.lon)
        if today.alwaysUp { return "Up all day" }
        if today.alwaysDown { return "Down all day" }
        let rise = [today.rise, tomorrow.rise].compactMap { $0 }.first { $0 > entry.date }
        let set = [today.set, tomorrow.set].compactMap { $0 }.first { $0 > entry.date }
        let f = DateFormatter()
        f.timeZone = entry.timeZone
        f.dateFormat = "h:mm a"
        var parts: [String] = []
        if let r = rise { parts.append((compact ? "↑ " : "Rises ") + f.string(from: r)) }
        if let s = set { parts.append((compact ? "↓ " : "Sets ") + f.string(from: s)) }
        if let r = rise, let s = set, s < r { parts.reverse() }
        return parts.joined(separator: compact ? "  " : " · ")
    }
}

@main
struct SkylineWidgets: WidgetBundle {
    var body: some Widget {
        WeatherWidget()
        MoonWidget()
    }
}
