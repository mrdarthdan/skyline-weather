# AI team brief: Skyline Weather

Three AI tools work on this repo. Claude leads and makes every change; Gemini reviews; a local model (Qwen 3.5 9B) drafts bulk content. Helpers receive this file as context.

## What this app is
A weather app for users who want more depth: current conditions and a 5-day forecast with historical outliers, a History & Trends page, moon phases, and a Solar Weather tab (sun activity, GPS and ham radio conditions, location-based aurora outlook, push alerts). Web app plus the iOS app "Skyline Weather by Crowder" with widgets, on TestFlight.

## Roles
- **Claude**: builds features and fixes, runs releases, keeps the Benchwright "Release" chain current. Fixes for the next update are GitHub issues labelled `next-update`.
- **Gemini**: before each external TestFlight or App Store release, reviews the codebase and checks App Store readiness.
- **Local model**: test data (forecast, history and solar payloads), placeholder copy, release notes drafts.

## What a Gemini release review checks
- Crash risks and behaviour when a weather or solar data source fails.
- Units, time zones and date handling in forecasts, history comparisons and alerts.
- Push notification setup and location permission use, with clear purpose text.
- Privacy labels match collected data; no keys or secrets in the client.
- Layout on small and large iPhones, including the tab bar.

## Rules
- Reviews list findings; they never edit the repo.
- Local-model output is checked by Claude before it is committed.
