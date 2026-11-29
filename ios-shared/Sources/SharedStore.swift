import Foundation

// shared.json in the App Group folder is how the app hands the widgets its location, units,
// the 30-year normals and its latest forecast (see web/native.js). This file is compiled into
// both the app and the widget extension.
//
// Sideloading tools rename the App Group when they re-sign, so both sides look for the real
// name the same way: ALTAppGroups in Info.plist (AltStore), then the groups in the
// provisioning profile (Sideloadly, App Store), then the build-time name.

struct SkyLocation: Codable {
    var name: String
    var region: String?
    var lat: Double
    var lon: Double
}

struct DayNormal: Codable {
    var hi: Double // °C
    var lo: Double
}

// Open-Meteo's forecast shape (metric units). Every value is optional: the service sends
// null now and then, and the saved snapshot drops nothing but may be older.
struct OMCurrent: Codable {
    var time: String
    var temperature_2m: Double?
    var apparent_temperature: Double?
    var is_day: Double?
    var weather_code: Double?
    var relative_humidity_2m: Double?
    var wind_speed_10m: Double?
    var precipitation: Double?
}

struct OMDaily: Codable {
    var time: [String]
    var weather_code: [Double?]?
    var temperature_2m_max: [Double?]?
    var temperature_2m_min: [Double?]?
    var precipitation_probability_max: [Double?]?
    var sunrise: [String?]?
    var sunset: [String?]?
}

struct OMHourly: Codable {
    var time: [String]
    var temperature_2m: [Double?]?
    var precipitation_probability: [Double?]?
    var weather_code: [Double?]?
    var is_day: [Double?]?
}

struct OMForecast: Codable {
    var current: OMCurrent
    var daily: OMDaily
    var hourly: OMHourly
    var timezone: String?
    var utc_offset_seconds: Double?
}

struct SharedState: Codable {
    var version: Int?
    var savedAt: Double?          // ms since 1970
    var location: SkyLocation?
    var units: String?            // "F" or "C"
    var timezone: String?
    var utcOffset: Double?        // seconds
    var normals: [String: DayNormal]?
    var snapshot: OMForecast?
}

enum SharedStore {
    static let buildGroup = "group.com.crowder.skylineweather"

    /// The containing app's bundle, from the app itself or from its widget extension.
    private static var appBundleURL: URL {
        let u = Bundle.main.bundleURL
        return u.pathExtension == "appex" ? u.deletingLastPathComponent().deletingLastPathComponent() : u
    }

    private static func infoGroups(_ info: [String: Any]?) -> [String] {
        (info?["ALTAppGroups"] as? [String]) ?? []
    }

    private static func profileGroups(_ bundle: URL) -> [String] {
        guard let data = try? Data(contentsOf: bundle.appendingPathComponent("embedded.mobileprovision")) else { return [] }
        let text = String(decoding: data, as: UTF8.self)
        guard let a = text.range(of: "<?xml"), let b = text.range(of: "</plist>", options: .backwards),
              a.lowerBound < b.upperBound,
              let xml = String(text[a.lowerBound..<b.upperBound]).data(using: .utf8),
              let plist = try? PropertyListSerialization.propertyList(from: xml, format: nil) as? [String: Any],
              let ent = plist["Entitlements"] as? [String: Any] else { return [] }
        return (ent["com.apple.security.application-groups"] as? [String]) ?? []
    }

    /// App Group names this install may have, most likely first.
    static func candidates() -> [String] {
        var out: [String] = []
        out += infoGroups(Bundle.main.infoDictionary)
        out += infoGroups(Bundle(url: appBundleURL)?.infoDictionary)
        out += profileGroups(Bundle.main.bundleURL)
        out += profileGroups(appBundleURL)
        out.append(buildGroup)
        var seen = Set<String>()
        let unique = out.filter { seen.insert($0).inserted }
        return unique.filter { $0.contains("skylineweather") } + unique.filter { !$0.contains("skylineweather") }
    }

    /// The shared folder and its App Group name, if this install was given one.
    static func folder() -> (group: String, url: URL)? {
        for g in candidates() {
            if let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: g) {
                return (g, url)
            }
        }
        return nil
    }

    private static var fileURL: URL? { folder()?.url.appendingPathComponent("shared.json") }

    static func read() -> SharedState? {
        guard let url = fileURL, let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(SharedState.self, from: data)
    }

    /// Writes what the app sent; returns the App Group used, or nil if there's no shared folder.
    @discardableResult
    static func write(_ data: Data) -> String? {
        guard let f = folder() else { return nil }
        do {
            try data.write(to: f.url.appendingPathComponent("shared.json"), options: .atomic)
            return f.group
        } catch {
            return nil
        }
    }
}
