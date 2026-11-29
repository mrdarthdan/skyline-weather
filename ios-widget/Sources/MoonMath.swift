import Foundation

// Moon phase, rise and set: a Swift port of web/moon.js (itself from SunCalc, BSD-2).
enum MoonMath {
    private static let rad = Double.pi / 180
    private static let dayS = 86400.0, J1970 = 2440588.0, J2000 = 2451545.0
    private static let e = rad * 23.4397

    private static func toDays(_ d: Date) -> Double { d.timeIntervalSince1970 / dayS - 0.5 + J1970 - J2000 }
    private static func rightAscension(_ l: Double, _ b: Double) -> Double {
        atan2(sin(l) * cos(e) - tan(b) * sin(e), cos(l))
    }
    private static func declination(_ l: Double, _ b: Double) -> Double {
        asin(sin(b) * cos(e) + cos(b) * sin(e) * sin(l))
    }
    private static func altitude(_ H: Double, _ phi: Double, _ dec: Double) -> Double {
        asin(sin(phi) * sin(dec) + cos(phi) * cos(dec) * cos(H))
    }
    private static func siderealTime(_ d: Double, _ lw: Double) -> Double { rad * (280.16 + 360.9856235 * d) - lw }
    private static func refraction(_ h0: Double) -> Double {
        let h = max(h0, 0)
        return 0.0002967 / tan(h + 0.00312536 / (h + 0.08901179))
    }
    private static func sunCoords(_ d: Double) -> (dec: Double, ra: Double) {
        let M = rad * (357.5291 + 0.98560028 * d)
        let C = rad * (1.9148 * sin(M) + 0.02 * sin(2 * M) + 0.0003 * sin(3 * M))
        let L = M + C + rad * 102.9372 + Double.pi
        return (declination(L, 0), rightAscension(L, 0))
    }
    private static func moonCoords(_ d: Double) -> (ra: Double, dec: Double, dist: Double) {
        let L = rad * (218.316 + 13.176396 * d), M = rad * (134.963 + 13.064993 * d), F = rad * (93.272 + 13.22935 * d)
        let l = L + rad * 6.289 * sin(M), b = rad * 5.128 * sin(F), dt = 385001 - 20905 * cos(M)
        return (rightAscension(l, b), declination(l, b), dt)
    }
    private static func moonAlt(_ date: Date, _ lat: Double, _ lng: Double) -> Double {
        let lw = rad * -lng, phi = rad * lat, d = toDays(date), c = moonCoords(d), H = siderealTime(d, lw) - c.ra
        let h = altitude(H, phi, c.dec)
        return h + refraction(h)
    }

    /// phase: 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. fraction: share lit.
    static func illumination(_ date: Date) -> (fraction: Double, phase: Double) {
        let d = toDays(date), s = sunCoords(d), m = moonCoords(d), sdist = 149598000.0
        let phi = acos(sin(s.dec) * sin(m.dec) + cos(s.dec) * cos(m.dec) * cos(s.ra - m.ra))
        let inc = atan2(sdist * sin(phi), m.dist - sdist * cos(phi))
        let angle = atan2(cos(s.dec) * sin(s.ra - m.ra),
                          sin(s.dec) * cos(m.dec) - cos(s.dec) * sin(m.dec) * cos(s.ra - m.ra))
        return ((1 + cos(inc)) / 2, 0.5 + 0.5 * inc * (angle < 0 ? -1 : 1) / Double.pi)
    }

    static let names = ["New moon", "Waxing crescent", "First quarter", "Waxing gibbous",
                        "Full moon", "Waning gibbous", "Last quarter", "Waning crescent"]
    static func phaseName(_ p: Double) -> String {
        let q = (p.truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1)
        return names[Int((q * 8).rounded()) % 8]
    }

    struct RiseSet { var rise: Date?; var set: Date?; var alwaysUp = false; var alwaysDown = false }

    /// Moonrise and moonset in the 24 hours from `start` (the location's local midnight).
    static func times(start: Date, lat: Double, lon: Double) -> RiseSet {
        let hc = 0.133 * rad
        func at(_ h: Double) -> Date { start.addingTimeInterval(h * 3600) }
        var h0 = moonAlt(at(0), lat, lon) - hc
        var rise: Double?, set: Double?
        var i = 1.0
        while i <= 24 {
            let h1 = moonAlt(at(i), lat, lon) - hc, h2 = moonAlt(at(i + 1), lat, lon) - hc
            let a = (h0 + h2) / 2 - h1, b = (h2 - h0) / 2, xe = -b / (2 * a), ye = (a * xe + b) * xe + h1
            let d = b * b - 4 * a * h1
            var roots = 0, x1 = 0.0, x2 = 0.0
            if d >= 0 {
                let dx = sqrt(d) / (abs(a) * 2)
                x1 = xe - dx; x2 = xe + dx
                if abs(x1) <= 1 { roots += 1 }
                if abs(x2) <= 1 { roots += 1 }
                if x1 < -1 { x1 = x2 }
            }
            if roots == 1 {
                if h0 < 0 { rise = i + x1 } else { set = i + x1 }
            } else if roots == 2 {
                rise = i + (ye < 0 ? x2 : x1)
                set = i + (ye < 0 ? x1 : x2)
            }
            if rise != nil && set != nil { break }
            h0 = h2
            i += 2
        }
        var r = RiseSet(rise: rise.map(at), set: set.map(at))
        if rise == nil && set == nil { if h0 > 0 { r.alwaysUp = true } else { r.alwaysDown = true } }
        return r
    }

    /// The next time the phase reaches `target` (0 new, 0.5 full) after `from`.
    static func nextPhase(after from: Date, target: Double) -> Date? {
        func gap(_ t: Double) -> Double {
            let p = illumination(Date(timeIntervalSince1970: t)).phase
            var g = (p - target).truncatingRemainder(dividingBy: 1)
            if g < 0 { g += 1 }
            return g >= 0.5 ? g - 1 : g // -0.5..<0.5
        }
        var t = from.timeIntervalSince1970, g = gap(t)
        for _ in 0..<(31 * 4) {
            let t2 = t + 6 * 3600, g2 = gap(t2)
            if g < 0 && g2 >= 0 {
                var lo = t, hi = t2
                while hi - lo > 60 { let mid = (lo + hi) / 2; if gap(mid) < 0 { lo = mid } else { hi = mid } }
                return Date(timeIntervalSince1970: hi)
            }
            t = t2; g = g2
        }
        return nil
    }
}
