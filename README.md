# Syfer Restaurants

NYC restaurant health grades, and what inspectors actually found. Android 11+.

<p>
  <img src="docs/search.png" width="250" alt="Search list sorted by distance">
  <img src="docs/restaurant.png" width="250" alt="A restaurant's latest inspection">
  <img src="docs/map.png" width="250" alt="Map with a grade pin on each building">
</p>

- Every restaurant's grade, with violations in plain words and the official text a tap away
- `B*` means the latest inspection scored in the B range but no grade card has been issued for it
- Works offline and updates itself from the city's data
- Map with subway lines, vegan filters, and sharing from Google Maps
- Optional notifications for sitting at a C or worse, or a saved restaurant getting a new grade

## Install

Download the latest APK from [Releases](../../releases) and open it on your phone.

## Build

`./gradlew assembleDebug` with JDK 17+ and Android SDK 36. `python3 tools/build_data.py` refreshes the bundled data.

To publish a signed release of the current version, press Run workflow on the Build action (or push a tag like `v2.6`). The signing key lives in the `SYFER_SIGNING` repository secret as `password:base64-of-keystore`, never in the repo. Forks need their own key.

## Credits

Data: [NYC DOHMH inspections](https://data.cityofnewyork.us/d/43nn-pn8j), NYC PLUTO, MTA, OpenStreetMap contributors. Map: MapLibre GL JS, OpenFreeMap. Icons: Lucide. Type: Bricolage Grotesque.
