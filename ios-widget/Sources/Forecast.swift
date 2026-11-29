import Foundation
import SwiftUI

// Weather for the widgets: where to show (the app's location, else Phoenix), a fresh
// Open-Meteo forecast (the same service and fields the app uses), and the app's saved
// forecast as a fallback when the widget can't get through.

struct WeatherState {
    var location: SkyLocation
    var units: String               // "F" or "C"
    var forecast: OMForecast?
    var utcOffset: Double           // seconds east of UTC, for Open-Meteo's local time strings
    var timeZone: TimeZone
    var normals: [String: DayNormal]
    var fetchedAt: Date
    var fromApp: Bool               // true when showing the app's saved copy (offline)
    var hasAppLocation: Bool

    static let phoenix = SkyLocation(name: "Phoenix", region: "Arizona, United States", lat: 33.4484, lon: -112.074)

    static var placeholder: WeatherState {
        let tz = TimeZone(identifier: "America/Phoenix") ?? .current
        return WeatherState(location: phoenix, units: "F", forecast: Sample.forecast, utcOffset: -25200, timeZone: tz,
                            normals: [:], fetchedAt: Date(), fromApp: false, hasAppLocation: true)
    }
}

enum WeatherLoader {
    static func load() async -> WeatherState {
        let shared = SharedStore.read()
        let loc = shared?.location ?? WeatherState.phoenix
        let units = shared?.units ?? "F"
        var state = WeatherState(location: loc, units: units, forecast: nil,
                                 utcOffset: shared?.utcOffset ?? Double(TimeZone.current.secondsFromGMT()),
                                 timeZone: shared?.timezone.flatMap(TimeZone.init(identifier:)) ?? .current,
                                 normals: shared?.normals ?? [:], fetchedAt: Date(), fromApp: false,
                                 hasAppLocation: shared?.location != nil)
        if let fc = await fetch(loc) {
            state.forecast = fc
            if let off = fc.utc_offset_seconds { state.utcOffset = off }
            if let tz = fc.timezone.flatMap(TimeZone.init(identifier:)) { state.timeZone = tz }
        } else if let snap = shared?.snapshot {
            state.forecast = snap
            state.fromApp = true
            state.fetchedAt = Date(timeIntervalSince1970: (shared?.savedAt ?? 0) / 1000)
        }
        return state
    }

    static func fetch(_ l: SkyLocation) async -> OMForecast? {
        var c = URLComponents(string: "https://api.open-meteo.com/v1/forecast")!
        c.queryItems = [
            URLQueryItem(name: "latitude", value: String(l.lat)),
            URLQueryItem(name: "longitude", value: String(l.lon)),
            URLQueryItem(name: "timezone", value: "auto"),
            URLQueryItem(name: "forecast_days", value: "7"),
            URLQueryItem(name: "current", value: "temperature_2m,apparent_temperature,is_day,weather_code,relative_humidity_2m,wind_speed_10m,precipitation"),
            URLQueryItem(name: "hourly", value: "temperature_2m,precipitation_probability,weather_code,is_day"),
            URLQueryItem(name: "daily", value: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset"),
        ]
        guard let url = c.url else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 15)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        guard let result = try? await URLSession.shared.data(for: req),
              let http = result.1 as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { return nil }
        return try? JSONDecoder().decode(OMForecast.self, from: result.0)
    }
}

// MARK: - Reading the forecast

struct HourPoint: Identifiable {
    var id: String { time }
    var time: String
    var date: Date
    var temp: Double?
    var code: Int
    var isDay: Bool
    var pop: Double?
}

struct DayPoint: Identifiable {
    var id: String { day }
    var day: String     // YYYY-MM-DD
    var code: Int
    var hi: Double?
    var lo: Double?
    var pop: Double?
    var normal: DayNormal?
}

extension WeatherState {
    /// Open-Meteo times are the location's local time ("2026-11-29T14:00").
    func date(_ s: String) -> Date? {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = s.count > 10 ? "yyyy-MM-dd'T'HH:mm" : "yyyy-MM-dd"
        return f.date(from: s).map { $0.addingTimeInterval(-utcOffset) }
    }

    /// The location's calendar date for a moment, as YYYY-MM-DD.
    func dayString(_ d: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: Int(utcOffset))
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: d)
    }

    func hours(from now: Date, count: Int) -> [HourPoint] {
        guard let h = forecast?.hourly else { return [] }
        var out: [HourPoint] = []
        for (i, t) in h.time.enumerated() {
            guard let d = date(t), d.addingTimeInterval(3600) > now else { continue }
            out.append(HourPoint(time: t, date: d,
                                 temp: h.temperature_2m?[safe: i] ?? nil,
                                 code: Int((h.weather_code?[safe: i] ?? nil) ?? 3),
                                 isDay: ((h.is_day?[safe: i] ?? nil) ?? 1) > 0,
                                 pop: h.precipitation_probability?[safe: i] ?? nil))
            if out.count == count { break }
        }
        return out
    }

    func days(from now: Date, count: Int) -> [DayPoint] {
        guard let d = forecast?.daily else { return [] }
        let today = dayString(now)
        var out: [DayPoint] = []
        for (i, t) in d.time.enumerated() where t >= today {
            out.append(DayPoint(day: t,
                                code: Int((d.weather_code?[safe: i] ?? nil) ?? 3),
                                hi: d.temperature_2m_max?[safe: i] ?? nil,
                                lo: d.temperature_2m_min?[safe: i] ?? nil,
                                pop: d.precipitation_probability_max?[safe: i] ?? nil,
                                normal: normals[t]))
            if out.count == count { break }
        }
        return out
    }

    /// Conditions at a moment: the reported current conditions for the first entry,
    /// the hourly forecast for later timeline entries.
    func now(at moment: Date) -> (temp: Double?, feels: Double?, code: Int, isDay: Bool) {
        if let c = forecast?.current, let cd = date(c.time), moment.timeIntervalSince(cd) < 45 * 60 {
            return (c.temperature_2m, c.apparent_temperature, Int(c.weather_code ?? 3), (c.is_day ?? 1) > 0)
        }
        if let h = hours(from: moment, count: 1).first {
            return (h.temp, nil, h.code, h.isDay)
        }
        let c = forecast?.current
        return (c?.temperature_2m, c?.apparent_temperature, Int(c?.weather_code ?? 3), (c?.is_day ?? 1) > 0)
    }

    // Units (the forecast and normals are metric; the app's choice decides what's shown).
    func t(_ c: Double?) -> String {
        guard let c else { return "—" }
        return "\(Int((units == "F" ? c * 9 / 5 + 32 : c).rounded()))°"
    }
    func tValue(_ c: Double) -> Double { units == "F" ? c * 9 / 5 + 32 : c }
    func diff(_ dc: Double) -> String {
        let v = Int((units == "F" ? dc * 9 / 5 : dc).rounded())
        return v == 0 ? "normal" : (v > 0 ? "+\(v)°" : "\(v)°")
    }

    func hourLabel(_ t: String) -> String {
        guard t.count >= 13, let h = Int(t.dropFirst(11).prefix(2)) else { return "" }
        return h == 0 ? "12a" : h == 12 ? "12p" : h < 12 ? "\(h)a" : "\(h - 12)p"
    }
    func dayLabel(_ day: String, today: String) -> String {
        if day == today { return "Today" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yyyy-MM-dd"
        guard let d = f.date(from: day) else { return "" }
        f.dateFormat = "EEE"
        return f.string(from: d)
    }
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}

// MARK: - Weather codes

enum WMO {
    static func text(_ c: Int) -> String {
        switch c {
        case 0: return "Clear"
        case 1: return "Mostly clear"
        case 2: return "Partly cloudy"
        case 3: return "Overcast"
        case 45: return "Fog"
        case 48: return "Freezing fog"
        case 51, 53: return "Drizzle"
        case 55: return "Heavy drizzle"
        case 56, 57: return "Freezing drizzle"
        case 61: return "Light rain"
        case 63: return "Rain"
        case 65: return "Heavy rain"
        case 66, 67: return "Freezing rain"
        case 71: return "Light snow"
        case 73: return "Snow"
        case 75: return "Heavy snow"
        case 77: return "Snow grains"
        case 80: return "Light showers"
        case 81: return "Showers"
        case 82: return "Heavy showers"
        case 85, 86: return "Snow showers"
        case 95: return "Thunderstorms"
        case 96, 99: return "Storms with hail"
        default: return "Cloudy"
        }
    }

    static func symbol(_ c: Int, day: Bool = true) -> String {
        switch c {
        case 0, 1: return day ? "sun.max.fill" : "moon.stars.fill"
        case 2: return day ? "cloud.sun.fill" : "cloud.moon.fill"
        case 3: return "cloud.fill"
        case 45, 48: return "cloud.fog.fill"
        case 51...57: return "cloud.drizzle.fill"
        case 65, 82: return "cloud.heavyrain.fill"
        case 61...67, 80, 81: return "cloud.rain.fill"
        case 71...77, 85, 86: return "cloud.snow.fill"
        case 95...99: return "cloud.bolt.rain.fill"
        default: return "cloud.fill"
        }
    }
}

// MARK: - Sample data for the widget gallery

enum Sample {
    static var forecast: OMForecast {
        let now = Date()
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: -25200)
        f.dateFormat = "yyyy-MM-dd'T'HH:00"
        let hours = (0..<30).map { f.string(from: now.addingTimeInterval(Double($0) * 3600)) }
        let temps: [Double?] = (0..<30).map { 22 + 6 * sin(Double($0) / 24 * 2 * .pi) }
        f.dateFormat = "yyyy-MM-dd"
        let days = (0..<7).map { f.string(from: now.addingTimeInterval(Double($0) * 86400)) }
        return OMForecast(
            current: OMCurrent(time: hours[0], temperature_2m: 22, apparent_temperature: 21, is_day: 1, weather_code: 1,
                               relative_humidity_2m: 24, wind_speed_10m: 9, precipitation: 0),
            daily: OMDaily(time: days, weather_code: [1, 2, 0, 3, 61, 1, 0],
                           temperature_2m_max: [24, 25, 23, 20, 17, 21, 23], temperature_2m_min: [10, 11, 9, 8, 7, 8, 9],
                           precipitation_probability_max: [0, 5, 0, 20, 60, 10, 0], sunrise: nil, sunset: nil),
            hourly: OMHourly(time: hours, temperature_2m: temps, precipitation_probability: Array(repeating: 0, count: 30),
                             weather_code: Array(repeating: 1, count: 30), is_day: Array(repeating: 1, count: 30)),
            timezone: "America/Phoenix", utc_offset_seconds: -25200)
    }
}
