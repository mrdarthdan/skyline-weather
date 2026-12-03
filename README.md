# Skyline Weather

Current conditions, a 5-day forecast against the 30-year normals, historical outliers, and 75+ years of history and trends for any place. Forecast from Open-Meteo; history from ERA5 reanalysis via the Open-Meteo Historical Weather API.

- **Web:** `web/` is the app as published on vPages (https://darthdan.vpages.site/skyline-weather/). Publish `index.html`, `moon.js` and `solar.js` there as they are (`native.js` is only loaded by the iPhone app; it does nothing on the web).
- **iPhone:** the same files, wrapped with [Capacitor](https://capacitorjs.com/), plus native home and lock screen widgets. Built by GitHub Actions.

## Moon

The dashboard has a Moon card (`web/moon.js`, shared with Shoot Planner): a drawing of how the moon looks right now (mirrored south of the equator; tap it to play the lunar cycle), how much is lit now and tonight, moonrise and moonset for the location's own day and time zone, the next full and new moon, and the phase for each of the next 7 nights.

## Solar Weather

A third tab (`#solar`, built by `web/solar.js`) for people who want the space weather numbers, plus a Solar weather card on the dashboard:

- **The Sun:** NASA SDO's latest image, current X-ray level and the biggest flare in 24 h, sunspot number (10 × regions + spots, from NOAA's region report), 10.7 cm solar flux, solar wind speed and Bz, and flare odds from the active regions.
- **NOAA scales** (R, S, G) now, with what each level means, and NOAA's 3-day outlook. NOAA watches, warnings and alerts from the last 24 h.
- **Kp:** the past 24 h and the 3-day forecast, with lines where GPS starts to suffer and where aurora becomes visible from the place you're looking at.
- **GPS:** expected effect and a drone check, from Kp and the R and S scales.
- **Ham radio:** day and night ratings for 80–40, 30–20, 17–15 and 12–10 m, worked out from solar flux, K index and flare blackouts, plus SFI, A/K, sunspots and an estimated noise level.
- **Aurora, for each place:** the place's geomagnetic latitude sets the Kp needed to see it (horizon, camera and overhead), which way to look (north, south or up), and the next three nights use the place's own sunset and sunrise and Open-Meteo cloud cover.
- **Alerts:** choose which events (X flare, G3+, aurora visible here, GPS degraded, 10 m open) get a banner at the top of the tab. In the iPhone app they also arrive as push notifications (below).

### Solar alert notifications (iPhone app)

- The app (`web/native.js`, Capacitor PushNotifications) asks for permission when you tap **Turn on notifications** on the Solar Weather tab, then sends its APNs token, location and alert choices to the `skyline-alerts` edge function in the shared Supabase project. It updates them when the place or the choices change.
- `supabase/functions/skyline-alerts` keeps phones in `public.skyline_push_devices` (server-only). A `pg_cron` job (`skyline-alerts-tick`) calls it every 10 minutes; it reads NOAA once and sends each phone the alerts it chose, once per event. Aurora is worked out for each phone's own place and dark hours.
- Setup: Push Notifications on the `com.crowder.skylineweather` App ID (then regenerate the App Store profile and update `IOS_PROFILE_APP_BASE64`), and an APNs key (.p8) entered in Supabase as the Edge Function secrets `APNS_KEY_P8` and `APNS_KEY_ID`. The App Store workflow adds the push entitlement when the profile has it. The AltStore build can't receive pushes.

Data: NOAA Space Weather Prediction Center JSON feeds (no key), refreshed every 15 minutes while the page is open and with the refresh button; the last good copy is saved so the tab still shows offline. GPS, HF and aurora visibility are rules of thumb, not official forecasts.

## iPhone app

Every push to `main` runs **Actions → Build iOS app**, which makes an unsigned `SkylineWeather.ipa`, published at a fixed link for AltStore:

https://github.com/mrdarthdan/skyline-weather/releases/download/ios-latest/SkylineWeather.ipa

**Actions → iOS App Store / TestFlight upload** (run by hand) signs it for the App Store and uploads it to App Store Connect, where it shows up in TestFlight.

What the app adds to the web version:

- **Widgets.** Two widgets, in the usual sizes:
  - *Weather*: small (current temperature, conditions, high/low), medium (plus the next 5 hours and how today's high compares to normal), large (plus the 5-day forecast with each day's range on a shared scale, a tick at the normal high, and the moon). Lock screen: a circular gauge (now between today's low and high), a rectangular one (temperature, conditions, high/low vs normal) and an inline one.
  - *Moon*: small (the moon as it looks, % lit, phase, next moonrise and moonset), plus circular, rectangular and inline lock screen versions.
- The widgets use the place you last looked at in the app, and your °F/°C choice. They fetch their own forecast from Open-Meteo every 30 minutes or so; if they can't get through they show the app's last saved forecast with a "no connection" mark. Normals come from the app (it works them out from the history), so open the app once after installing to fill them in. Until then the widgets show Phoenix.
- **Works offline** for the parts that can: Chart.js is built in rather than loaded from a CDN.
- **Location.** The 📍 button uses the phone's GPS (iOS asks once).
- **Opens from other apps.** The app answers `skylineweather://` links (the widgets use them).

### How the build works

`scripts/build-www.mjs` copies `web/` to `www/`, swaps the Chart.js CDN copy for the one in `node_modules`, and adds Capacitor and `native.js`. The workflow creates the iOS project (`npx cap add ios`), generates the icon and launch screen from `assets/`, sets the Info.plist entries, syncs, then runs `scripts/ios-add-widget.rb`, which adds the widget extension to the Xcode project and points the storyboard at `SkylineViewController` (which registers the app's `SkylineWidget` plugin). It then builds an unsigned archive with `xcodebuild` and signs the app and the widget (ad hoc for sideloading, or with the distribution certificate for the App Store).

| Folder | What's in it |
| --- | --- |
| `web/` | The web app (`index.html`, `moon.js`) and `native.js` (app only) |
| `ios-shared/Sources` | `SharedStore.swift`: the App Group file the app and widgets share. Compiled into both. |
| `ios-app/Sources` | `SkylineWidgetPlugin.swift`: the Capacitor plugin `native.js` calls, and the view controller that registers it |
| `ios-widget/` | The WidgetKit extension: Info.plist, entitlements and Swift sources |

The app and the widgets share data through the App Group `group.com.crowder.skylineweather`. AltStore renames App Groups when it re-signs, so both sides look the real name up at run time (from `ALTAppGroups`, then the provisioning profile).

### App Store / TestFlight setup

1. In the Apple Developer portal, create the App Group `group.com.crowder.skylineweather`, and the App IDs `com.crowder.skylineweather` and `com.crowder.skylineweather.widget`, each with the App Groups capability set to that group.
2. Make an **App Store Connect** distribution profile for each App ID.
3. In App Store Connect, create the app with the bundle ID `com.crowder.skylineweather`.
4. Add these repository secrets (the certificate and API key are the same ones the other apps use):
   `IOS_DIST_P12_BASE64`, `IOS_DIST_P12_PASSWORD`, `IOS_PROFILE_APP_BASE64`, `IOS_PROFILE_WIDGET_BASE64`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8`.
5. Bump `version` in `package.json` for each release; the build number goes up on its own.
