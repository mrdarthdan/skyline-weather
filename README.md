# Skyline Weather

Current conditions, a 5-day forecast against the 30-year normals, historical outliers, and 75+ years of history and trends for any place. Forecast from Open-Meteo; history from ERA5 reanalysis via the Open-Meteo Historical Weather API.

- **Web:** `web/` is the app as published on vPages (https://darthdan.vpages.site/skyline-weather/). Publish `index.html` and `moon.js` there as they are (`native.js` is only loaded by the iPhone app; it does nothing on the web).
- **iPhone:** the same files, wrapped with [Capacitor](https://capacitorjs.com/), plus native home and lock screen widgets. Built by GitHub Actions.

## Moon

The dashboard has a Moon card (`web/moon.js`, shared with Shoot Planner): a drawing of how the moon looks right now (mirrored south of the equator; tap it to play the lunar cycle), how much is lit now and tonight, moonrise and moonset for the location's own day and time zone, the next full and new moon, and the phase for each of the next 7 nights.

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
