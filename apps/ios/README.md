# Storyshelf for iPhone (trial)

A [Capacitor](https://capacitorjs.com) shell around the web app, with a small native audio player (`ios/App/App/NativePlayerPlugin.swift`, AVPlayer). It exists to answer one question: does playback that moves into native code keep working when the phone is locked? Nothing here changes the web app. The real player does not use the native one yet; the only way to reach it is the test page at `/debug/native-audio`.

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

## Running the phone test

Install the build from TestFlight, open it and sign in. Then Settings, Diagnostics, Player log, and the Native audio test link. The page has a numbered script. In short: pause a book, lock the phone for 10 minutes, press Play on the lock screen and from the headphones; then leave a book playing locked, and jump to the end of a file to see the next one start. Press Copy report afterwards and send it on. It holds the page log, the native log and a summary of whether the page's code ran while locked; it contains no server address, token or user name.

The page never saves your place on the server.
