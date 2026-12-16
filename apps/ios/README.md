# Storyshelf for iPhone

A [Capacitor](https://capacitorjs.com) shell around the web app, with a small native audio player (`ios/App/App/NativePlayerPlugin.swift`, AVPlayer). In web audio, Play on the lock screen stops working after a long pause; the native player keeps going.

The app's player is the web app's own (`apps/web/src/player/engine.ts`). Only in this app, its audio element is a stand-in backed by the native player (`apps/web/src/nativeAudio/nativeElement.ts`); the website still uses a plain `<audio>`. The native player moves between files, obeys the lock screen and stops for the sleep timer by itself. Saving your place stays in the web code, which catches up when the app wakes if iOS suspended it.

A downloaded book streams through the native player while the server can be reached, and plays its downloaded copy through web audio when it can't, because the native player can't open files the web view keeps.

It uses Swift Package Manager (no CocoaPods), so the Xcode project is committed and built on a Mac in CI.

## Build

From the repository root:

```
pnpm install
pnpm --filter @storyshelf/web build
pnpm --filter @storyshelf/ios exec cap sync ios
```

`cap sync` copies the web build into the app and writes its Swift package. Open `apps/ios/ios/App/App.xcodeproj` on a Mac, or let `.github/workflows/ios.yml` do it. CI compiles the app unsigned on every pull request and push to `main` that touches the app or the web code, on a GitHub-hosted Mac.

The app starts in hosted mode and asks for your Audiobookshelf address, like the hosted site.

## One-time set-up (the owner)

1. In the Apple Developer account: create the App ID `uk.co.joepitts.storyshelf` and an app record in App Store Connect with the same bundle ID.
2. Create an App Store Connect API key with the Admin role. App Manager isn't enough: the upload signs with Apple's cloud-managed certificate, and fails with "No profiles for … were found". In the repository, create a GitHub environment named `testflight`, with a required reviewer, restricted to the `main` branch. Store these there:
   - variable `APPLE_TEAM_ID`
   - secrets `APP_STORE_CONNECT_API_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID` and `APP_STORE_CONNECT_API_KEY` (the contents of the `.p8` file)
3. In Audiobookshelf, add `capacitor://localhost` to the CORS allowed origins (`ALLOWED_ORIGINS`, or Settings), as for the hosted site. Use an `https://` server address; the app has no exception for plain `http://`.

To send a build to TestFlight: Actions, iOS, Run workflow, on `main`. It signs with the API key and uploads; the build number is the run number. It stops early with a message if a setting is missing.

## Bottom bar (iOS 26 and later, iPhone)

On iOS 26 and later the app wraps its one web view in a native Liquid Glass tab bar (Library, Series, History, Settings, Search) with a now-playing mini player above it. The bar shrinks as the page scrolls. The web code drives it through the `GlassBar` plugin (`ios/App/App/GlassBar.swift`): `isAvailable`, `setTab`, `setVisible` and `setNowPlaying`, and it hears `tab`, `open`, `togglePlay` and `skipBack`. The bar starts hidden. On older systems and on iPad there is no bar and `isAvailable` says so.

The page keeps one web view for every tab, so a tab change never reloads it. Pad the bottom of the page with `env(safe-area-inset-bottom)`: it follows the bar as it is full, shrunk or hidden.

## Running the phone test

Install the build from TestFlight, open it and sign in. To test the player itself, play a book, lock the phone, and check its place on another device before unlocking.

To test the native player alone: Settings, Diagnostics, Player log, and the Native audio test link. The page has a numbered script. In short: pause a book, lock the phone for 10 minutes, press Play on the lock screen and from the headphones; then leave a book playing locked, and jump to the end of a file to see the next one start. Press Copy report afterwards and send it on. It holds the page log, the native log and a summary of whether the page's code ran while locked; it contains no server address, token or user name.

Starting a test closes the book in the player. The page never saves your place on the server.
