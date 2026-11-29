import WidgetKit
import SwiftUI

// Skyline Weather: current conditions, the next hours and the 5-day forecast with each
// day's 30-year normal. Home screen: small, medium, large. Lock screen: circular,
// rectangular, inline.

struct WeatherEntry: TimelineEntry {
    let date: Date
    let state: WeatherState
}

struct WeatherProvider: TimelineProvider {
    func placeholder(in context: Context) -> WeatherEntry {
        WeatherEntry(date: Date(), state: .placeholder)
    }

    func getSnapshot(in context: Context, completion: @escaping (WeatherEntry) -> Void) {
        if context.isPreview && SharedStore.read()?.location == nil {
            completion(WeatherEntry(date: Date(), state: .placeholder)); return
        }
        Task { completion(WeatherEntry(date: Date(), state: await WeatherLoader.load())) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<WeatherEntry>) -> Void) {
        Task {
            let state = await WeatherLoader.load()
            let now = Date()
            // One entry now, then one on each of the next few hours from the hourly forecast,
            // so the temperature keeps moving even if iOS delays the next refresh.
            var entries = [WeatherEntry(date: now, state: state)]
            let top = Calendar.current.dateInterval(of: .hour, for: now)?.end ?? now.addingTimeInterval(3600)
            for h in 0..<6 { entries.append(WeatherEntry(date: top.addingTimeInterval(Double(h) * 3600), state: state)) }
            // Try again sooner when the forecast couldn't be fetched.
            let next = now.addingTimeInterval(state.fromApp || state.forecast == nil ? 15 * 60 : 30 * 60)
            completion(Timeline(entries: entries, policy: .after(next)))
        }
    }
}

struct WeatherWidget: Widget {
    let kind = "SkylineWeather"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: WeatherProvider()) { entry in
            WeatherWidgetView(entry: entry)
                .widgetURL(URL(string: "skylineweather://today"))
        }
        .configurationDisplayName("Weather")
        .description("Current conditions and the forecast, with how each day compares to normal.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge,
                            .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

// MARK: - Views

struct WeatherWidgetView: View {
    @Environment(\.widgetFamily) var family
    let entry: WeatherEntry
    var s: WeatherState { entry.state }

    var body: some View {
        switch family {
        case .accessoryCircular: CircularView(entry: entry).containerBackground(.clear, for: .widget)
        case .accessoryRectangular: RectangularView(entry: entry).containerBackground(.clear, for: .widget)
        case .accessoryInline: InlineView(entry: entry).containerBackground(.clear, for: .widget)
        case .systemMedium: MediumView(entry: entry).skyBackground(day: s.now(at: entry.date).isDay)
        case .systemLarge, .systemExtraLarge: LargeView(entry: entry).skyBackground(day: s.now(at: entry.date).isDay)
        default: SmallView(entry: entry).skyBackground(day: s.now(at: entry.date).isDay)
        }
    }
}

extension View {
    /// The app's hero gradient: blue by day, deep navy at night.
    func skyBackground(day: Bool) -> some View {
        self.foregroundStyle(.white)
            .containerBackground(for: .widget) {
                LinearGradient(colors: day ? [Color(hex: 0x2A78D6), Color(hex: 0x86B6EF)]
                                           : [Color(hex: 0x0D1B33), Color(hex: 0x26345C)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
            }
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

struct WeatherIcon: View {
    let code: Int
    let day: Bool
    var size: CGFloat = 20
    var body: some View {
        Image(systemName: WMO.symbol(code, day: day))
            .symbolRenderingMode(.multicolor)
            .font(.system(size: size))
            .frame(width: size * 1.25, height: size * 1.1)
    }
}

/// "+4° vs normal" for today's high, when the app has saved the normals.
struct NormalNote: View {
    let s: WeatherState
    let day: DayPoint?
    var body: some View {
        if let text = s.normalNote(day) {
            Text(text)
                .font(.caption2.weight(.semibold))
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(.white.opacity(0.2), in: Capsule())
        }
    }
}

extension WeatherState {
    /// "+4° vs normal" for a day's high, when the app has saved that day's normal.
    func normalNote(_ day: DayPoint?) -> String? {
        guard let d = day, let hi = d.hi, let n = d.normal else { return nil }
        let text = diff(hi - n.hi)
        return text == "normal" ? "Normal high" : "\(text) vs normal"
    }
}

struct Header: View {
    let s: WeatherState
    var body: some View {
        HStack(spacing: 3) {
            if s.hasAppLocation == false { Image(systemName: "location.slash").font(.caption2) }
            Text(s.location.name).font(.caption.weight(.semibold)).lineLimit(1)
            if s.fromApp { Image(systemName: "wifi.slash").font(.caption2).opacity(0.8) }
        }
    }
}

struct SmallView: View {
    let entry: WeatherEntry
    var body: some View {
        let s = entry.state, n = s.now(at: entry.date), today = s.days(from: entry.date, count: 1).first
        VStack(alignment: .leading, spacing: 2) {
            Header(s: s)
            Text(s.t(n.temp)).font(.system(size: 44, weight: .medium, design: .serif)).minimumScaleFactor(0.7)
            Spacer(minLength: 0)
            WeatherIcon(code: n.code, day: n.isDay, size: 18)
            Text(WMO.text(n.code)).font(.caption.weight(.semibold)).lineLimit(1)
            if let t = today {
                Text("H \(s.t(t.hi))  L \(s.t(t.lo))").font(.caption2).opacity(0.9)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

struct MediumView: View {
    let entry: WeatherEntry
    var body: some View {
        let s = entry.state, n = s.now(at: entry.date), today = s.days(from: entry.date, count: 1).first
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Header(s: s)
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(s.t(n.temp)).font(.system(size: 42, weight: .medium, design: .serif)).minimumScaleFactor(0.7)
                }
                Text(WMO.text(n.code)).font(.caption.weight(.semibold)).lineLimit(1)
                if let t = today { Text("H \(s.t(t.hi))  L \(s.t(t.lo))").font(.caption2).opacity(0.9) }
                Spacer(minLength: 0)
                NormalNote(s: s, day: today)
            }
            .frame(width: 112, alignment: .leading)
            HStack(spacing: 0) {
                ForEach(s.hours(from: entry.date, count: 5)) { h in
                    VStack(spacing: 4) {
                        Text(h.date <= entry.date ? "Now" : s.hourLabel(h.time)).font(.caption2).opacity(0.85)
                        WeatherIcon(code: h.code, day: h.isDay, size: 17)
                        Text(s.t(h.temp)).font(.footnote.weight(.semibold))
                        Text((h.pop ?? 0) >= 10 ? "\(Int(h.pop!))%" : " ").font(.system(size: 9)).opacity(0.85)
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            .frame(maxHeight: .infinity)
        }
    }
}

struct LargeView: View {
    let entry: WeatherEntry
    var body: some View {
        let s = entry.state, n = s.now(at: entry.date)
        let days = s.days(from: entry.date, count: 6), todayStr = s.dayString(entry.date)
        let lo = days.compactMap(\.lo).min() ?? 0, hi = days.compactMap(\.hi).max() ?? 1
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 0) {
                    Header(s: s)
                    Text(s.t(n.temp)).font(.system(size: 44, weight: .medium, design: .serif))
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    WeatherIcon(code: n.code, day: n.isDay, size: 26)
                    Text(WMO.text(n.code)).font(.caption.weight(.semibold))
                    if let f = n.feels { Text("Feels \(s.t(f))").font(.caption2).opacity(0.9) }
                }
            }
            HStack(spacing: 0) {
                ForEach(s.hours(from: entry.date, count: 6)) { h in
                    VStack(spacing: 3) {
                        Text(h.date <= entry.date ? "Now" : s.hourLabel(h.time)).font(.caption2).opacity(0.85)
                        WeatherIcon(code: h.code, day: h.isDay, size: 15)
                        Text(s.t(h.temp)).font(.caption.weight(.semibold))
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            Divider().overlay(.white.opacity(0.35))
            VStack(spacing: 5) {
                ForEach(days.prefix(5)) { d in
                    HStack(spacing: 8) {
                        Text(s.dayLabel(d.day, today: todayStr)).font(.caption.weight(.semibold)).frame(width: 42, alignment: .leading)
                        WeatherIcon(code: d.code, day: true, size: 14)
                        Text((d.pop ?? 0) >= 10 ? "\(Int(d.pop!))%" : "").font(.caption2).frame(width: 30, alignment: .leading).opacity(0.9)
                        Text(s.t(d.lo)).font(.caption).opacity(0.85).frame(width: 30, alignment: .trailing)
                        RangeBar(lo: d.lo ?? lo, hi: d.hi ?? hi, minAll: lo, maxAll: hi, normal: d.normal)
                        Text(s.t(d.hi)).font(.caption.weight(.semibold)).frame(width: 30, alignment: .leading)
                    }
                }
            }
            Spacer(minLength: 0)
            MoonLine(s: s, at: entry.date)
        }
    }
}

/// The day's low-to-high span on a shared scale, with a tick where the normal high sits.
struct RangeBar: View {
    let lo: Double, hi: Double, minAll: Double, maxAll: Double
    let normal: DayNormal?
    var body: some View {
        GeometryReader { g in
            let span = max(maxAll - minAll, 1), w = g.size.width
            let x0 = (lo - minAll) / span * w, x1 = (hi - minAll) / span * w
            ZStack(alignment: .leading) {
                Capsule().fill(.white.opacity(0.22)).frame(height: 5)
                Capsule().fill(LinearGradient(colors: [Color(hex: 0x9CC8FF), Color(hex: 0xFFB15C)], startPoint: .leading, endPoint: .trailing))
                    .frame(width: max(x1 - x0, 5), height: 5).offset(x: x0)
                if let n = normal, n.hi >= minAll, n.hi <= maxAll {
                    Rectangle().fill(.white).frame(width: 2, height: 9).offset(x: (n.hi - minAll) / span * w - 1)
                }
            }
            .frame(maxHeight: .infinity)
        }
        .frame(height: 12)
    }
}

struct MoonLine: View {
    let s: WeatherState
    let at: Date
    var body: some View {
        let m = MoonMath.illumination(at)
        HStack(spacing: 6) {
            MoonView(phase: m.phase, south: s.location.lat < 0).frame(width: 16, height: 16)
            Text("\(MoonMath.phaseName(m.phase)) · \(Int((m.fraction * 100).rounded()))% lit").font(.caption2)
            Spacer()
            if s.fromApp {
                Text("Saved \(s.fetchedAt, style: .relative) ago").font(.caption2).opacity(0.75)
            }
        }
    }
}

// MARK: Lock screen

struct CircularView: View {
    let entry: WeatherEntry
    var body: some View {
        let s = entry.state, n = s.now(at: entry.date), today = s.days(from: entry.date, count: 1).first
        if let lo = today?.lo, let hi = today?.hi, let t = n.temp, hi > lo {
            Gauge(value: min(max(t, lo), hi), in: lo...hi) {
                Image(systemName: WMO.symbol(n.code, day: n.isDay))
            } currentValueLabel: {
                Text(s.t(t))
            } minimumValueLabel: {
                Text("\(Int(s.tValue(lo).rounded()))")
            } maximumValueLabel: {
                Text("\(Int(s.tValue(hi).rounded()))")
            }
            .gaugeStyle(.accessoryCircular)
        } else {
            VStack(spacing: 0) {
                Image(systemName: WMO.symbol(n.code, day: n.isDay)).font(.body)
                Text(s.t(n.temp)).font(.headline)
            }
        }
    }
}

struct RectangularView: View {
    let entry: WeatherEntry
    var body: some View {
        let s = entry.state, n = s.now(at: entry.date), today = s.days(from: entry.date, count: 1).first
        VStack(alignment: .leading, spacing: 0) {
            Text(s.location.name).font(.caption2.weight(.semibold)).lineLimit(1).widgetAccentable()
            HStack(spacing: 4) {
                Image(systemName: WMO.symbol(n.code, day: n.isDay))
                Text(s.t(n.temp)).font(.headline)
                Text(WMO.text(n.code)).font(.caption).lineLimit(1)
            }
            if let t = today {
                let note = s.normalNote(t).map { "  " + $0 } ?? ""
                Text("H \(s.t(t.hi)) L \(s.t(t.lo))" + note)
                    .font(.caption2).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct InlineView: View {
    let entry: WeatherEntry
    var body: some View {
        let s = entry.state, n = s.now(at: entry.date)
        Label("\(s.t(n.temp)) \(WMO.text(n.code))", systemImage: WMO.symbol(n.code, day: n.isDay))
    }
}
