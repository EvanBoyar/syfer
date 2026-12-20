# Syfer

NYC restaurant grades for Android. Search any restaurant in the five boroughs, see the grade in its window, and read what inspectors actually found: a plain-language headline for each violation, with the city's official wording one tap away.

- **Search** by name or ZIP. Results start closest-first when location is allowed; you can also sort by worst results, latest inspection, or name, and filter by grade, borough, cuisine, vegan, and Health Department closures.
- **Map** with a pin per building, colored by grade, the worst result on top where restaurants share an address. Rotate it with two fingers, or let it turn to face the way you're facing. Optional subway overlay, and a switch to show only what matches the Search filters.
- **Saved** keeps the places you care about.
- **Restaurant page**: current grade, latest inspection score on the A/B/C scale, critical violations first, full inspection history.
- **Share from Google Maps**: on a restaurant in Maps, tap Share and pick Syfer.
- **Dining alerts** (off by default): a notification if you've been at a poorly graded restaurant for about 20 minutes, with any number of areas to ignore.

Syfer is independent and not affiliated with the city.

## How the data works

The whole restaurant list and every inspection ship inside the app, so lists, search, filters, the map pins and restaurant pages work with no connection and respond instantly. When the phone is online the app keeps itself current:

- When the city publishes a new day of data, restaurants inspected in the last 30 days are fetched again and merged in (a few hundred KB).
- Once a week the full restaurant list is replaced (about 13 MB), which also removes restaurants the city has dropped.
- Opening a restaurant shows what's on the phone immediately, then checks the city for anything newer and keeps a copy.
- Every two weeks the vegan tags are re-read from OpenStreetMap and re-matched to city records (about 400 KB).
- Every month the subway lines and stations are re-read from the MTA's open data.

Sources:

- NYC Department of Health and Mental Hygiene, [restaurant inspection results](https://data.cityofnewyork.us/Health/DOHMH-New-York-City-Restaurant-Inspection-Results/43nn-pn8j) (NYC Open Data, updated daily).
- NYC PLUTO tax lots, for the centre point of each restaurant's building, so map pins sit on the building rather than the street.
- OpenStreetMap `diet:vegan` tags, matched to city records by location and name. The city records one cuisine per restaurant, so these tags are what makes "Caribbean and vegan" possible. Coverage is partial: a few hundred restaurants.
- MTA open data for subway lines and stations.
- Map tiles: OpenFreeMap vector tiles built from OpenStreetMap, in its "bright" style (light) and "dark" style with place labels added (dark). Tiles need a connection; offline, pins are drawn on a plain backdrop.

`tools/build_data.py` rebuilds the snapshot in `app/src/main/assets/www/data/` (Python 3, standard library only, about a minute). The GitHub workflow runs it before each build.

## What the grade marks mean

- **A, B, C**: the posted grade, in the colors of the city's cards (blue, green, orange).
- **A\*, B\*, C\***: not the card in the window, but what the latest inspection score would earn. Three cases: the restaurant is contesting a B or C (its card says "Grade Pending"); it was inspected and scored but has no grade yet; or its posted grade has been overtaken by a newer, worse inspection that the city hasn't graded yet. The restaurant's page says which, and what the window card still shows.
- **Closed** (solid red): the latest inspection ended with a closure order and no reopening is on record.
- **Was closed** (red hazard stripes): closed by the Health Department, allowed to reopen, and not graded since.
- Any restaurant closed in the past 12 months carries a note in lists and on its page, whatever its grade now.

## Install

Download the newest `Syfer-x.y.apk` from this repository's Releases page and open it on your phone. Android will ask you to allow installing from your browser or file manager the first time. Runs on Android 11 and newer.

## Build

Requirements: JDK 17 or newer and the Android SDK (API 36).

- **Android Studio**: open this folder, let it sync, press Run.
- **Command line**: `./gradlew assembleDebug`, then find the APK at `app/build/outputs/apk/debug/app-debug.apk`.

## Releases and signing

Pushing a tag like `v2.6` makes GitHub Actions refresh the data, build a signed APK and publish it as a release.

Android only installs an update over an existing copy when both are signed with the same key, so every release is signed with one long-lived key. That key is not in this repository. The workflow reads it from one repository secret, `SYFER_SIGNING`, which is the keystore password, a colon, and the PKCS12 keystore as base64:

    echo "PASSWORD:$(base64 -w0 syfer-release.p12)"

The key alias is `syfer`.

To sign a build on your own machine, set `SYFER_KEYSTORE` to the keystore's path and `SYFER_KEYSTORE_PASSWORD`, then run `./gradlew assembleRelease`. Without them the release build comes out unsigned.

If you fork this, create your own key (`keytool -genkeypair -storetype PKCS12 -keystore my.p12 -alias syfer -keyalg RSA -keysize 2048 -validity 10950`) and set that secret. A phone that has the original Syfer must uninstall it first, because the keys differ.

Release fingerprint (SHA-256): `C0:8E:B6:6A:4D:82:38:AB:03:F4:6A:57:CB:BD:79:92:D3:B5:B0:9A:FD:DF:C1:77:30:04:5F:E6:36:9A:C7:58`

## How it's put together

    tools/build_data.py                      builds the offline data snapshot
    app/src/main/
      java/app/syfer/nyc/MainActivity.java   Android shell (no libraries)
      assets/www/
        index.html, styles.css               the interface
        data.js                              in-memory restaurant store, search, sync
        app.js                               screens, map, navigation, share handling
        violations.js                        official wording -> plain-language headline
        data/                                the snapshot (restaurants, inspections, subway)
        icons.js                             violation icons from Lucide (ISC License)
        vendor/maplibre-gl.*                 MapLibre GL JS (BSD-3-Clause)
        fonts/bricolage.woff2                Bricolage Grotesque (SIL Open Font License)
      res/                                   theme, launcher icon

The interface is HTML/CSS/JS running in a WebView, served from a private in-app https origin. The shell handles edge-to-edge insets, light/dark mode, the Back gesture, location permission, the share target, and opening Maps and the dialer.

### Dining alerts

`Alerts.java` and `AlertJobService.java`. While alerts are on, Android's JobScheduler runs a check about every 15 minutes (its minimum), skipped when the battery is low. Each check asks for one Wi-Fi/cell-based position, never GPS, and reuses a recent fix from another app when there is one. Two checks in a row at the same flagged restaurant, at least 14 minutes apart and outside every ignored area, produce one notification; the same restaurant won't notify again for 30 days. With alerts off, nothing is scheduled.

It needs "Allow all the time" location and notification permission. City location readings can be off by a building or two, so an alert means "at or right next to".

### Violation headlines

The city reuses violation codes over time, so `violations.js` matches on the official text rather than the code. Anything unmatched falls back to the first sentence of the official text. To add or change a headline, edit the `RULES` list.

## Saved-restaurant notifications

The switch at the top of the Saved tab turns these on. `SavedJobService` runs about twice a day, sends the city one small request covering every saved restaurant, and notifies you when one gets a new grade, a new scored inspection, or is closed. The first check only records where things stand. It uses no location.
