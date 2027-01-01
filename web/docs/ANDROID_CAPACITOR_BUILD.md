# Android Capacitor builds (staging vs production)

This project’s Android shell loads the site from a **live URL**. `CAPACITOR_SERVER_URL` (see `web/capacitor.config.ts`) is baked in at sync time; when it is one of the two Freedom Times origins, the Android app opens the editor's saved choice instead, which defaults to **production** (see [Staging / production switch (#149)](#staging--production-switch-149)). Use the helper script so the URL, Capacitor assets, and Gradle build stay aligned.

## Script

From the **repository root**:

```powershell
.\scripts\build-android-capacitor.ps1 -BuildType Debug -Target Staging
.\scripts\build-android-capacitor.ps1 -BuildType Release -Target Production
```

### Parameters

| Parameter | Values | Default | Purpose |
|-----------|--------|---------|---------|
| `-BuildType` | `Debug`, `Release` | `Debug` | Gradle task: `assembleDebug` or `assembleRelease`. |
| `-Target` | `Staging`, `Production` | `Staging` | Sets `CAPACITOR_SERVER_URL` to `https://staging.freedomtimes.news` or `https://freedomtimes.news`. On Android both give the same switchable app, which opens production until an editor switches it (#149). |
| `-JavaHome` | Path to JDK root | `$env:JAVA_HOME` or common Android OpenJDK path | Must contain `bin\java.exe`. |
| `-SkipCapSync` | Switch | off | Skip `npm run cap:sync:android` (only run Gradle). |
| `-RefreshLauncherIcons` | Switch | off | Run `npm run android:launcher-icons` first (PNG launchers from `web/public/favicon.svg`). |

### What the script does

1. Sets `CAPACITOR_SERVER_URL` for the chosen **Target**.
2. Unless `-SkipCapSync`: runs `npm run cap:sync:android` in `web/` (updates `android/app/src/main/assets/capacitor.config.json` and web assets).
3. Runs `gradlew.bat assembleDebug` or `assembleRelease` in `web/android/`.
4. Prints the expected APK path when the file exists.

### APK output locations

- **Debug:** `web/android/app/build/outputs/apk/debug/app-debug.apk`
- **Release:** `web/android/app/build/outputs/apk/release/app-release.apk` if signing is configured, otherwise often `app-release-unsigned.apk` (see below).

## Prerequisites

- **Node:** dependencies installed in `web/` (`npm ci` or `npm install`).
- **JDK 21:** e.g. `C:\Program Files\Android\openjdk\jdk-21.0.8` — set `JAVA_HOME` or pass `-JavaHome`.
- **Android SDK:** `web/android/local.properties` with `sdk.dir=...` (see [LOCAL_DEV_REQUIREMENTS.md](../../LOCAL_DEV_REQUIREMENTS.md) § Android).
- **Firebase (push):** optional for building; required for FCM at runtime — `web/android/app/google-services.json` (gitignored).

## Release bundle for Google Play (#349)

`.github/workflows/android-release.yml` (**Android Release Bundle**) builds a signed `app-release.aab` that opens `https://freedomtimes.news`. It runs only when started by hand on `main` (Actions → Android Release Bundle → Run workflow, or `gh workflow run android-release.yml --ref main`). It does **not** upload to Play: download the `freedomtimes-release-aab-<versionCode>` artifact (kept 30 days), unzip it and upload the `.aab` in the Play Console.

**This repository is public:** any signed-in GitHub user can download the artifact, and can read the upload certificate's name inside it.

### One-time setup (repository owner)

Do these in order, in PowerShell. The job fails, naming what is missing, until all five secrets are set.

**1. Create the `play-release` environment, limited to `main`.** Do this before the first run and before any secret: a run that names a missing environment creates it with no branch restriction. The environment's branch policy is what protects the upload key; the `main` check inside the workflow file can be removed by any branch. You can also add yourself as a required reviewer under Settings → Environments, as `production` has.

```powershell
$repo = "cultpodcasts/freedomtimes"
'{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' |
  gh api -X PUT "repos/$repo/environments/play-release" --input -
gh api -X POST "repos/$repo/environments/play-release/deployment-branch-policies" -f name=main -f type=branch
gh api "repos/$repo/environments/play-release/deployment-branch-policies" --jq ".branch_policies[].name"   # must print only: main
```

**2. Create the upload key**, new and for Freedom Times only. Keep the file in a folder outside every git checkout. Use the `-dname` and alias exactly as below: the certificate name is public and must not name a person. It cannot be changed once Play has registered the key, short of a key reset.

```powershell
$dir = "$HOME\freedomtimes-keys"
New-Item -ItemType Directory -Force $dir | Out-Null
& "C:\Program Files\Android\openjdk\jdk-21.0.8\bin\keytool.exe" -genkeypair -v -keystore "$dir\freedomtimes-upload.jks" -alias upload -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Freedom Times, O=Freedom Times"
```

`keytool` asks for a password. With its default PKCS12 format the key password is the store password. Back up the file and password outside GitHub: secrets cannot be read back. The job refuses a certificate with any other subject.

**3. Set the five secrets** in the environment. `gh` prompts for each typed value: the alias is `upload`, and both password secrets take the same password. Never set these as repository secrets, which any branch's workflow can read.

```powershell
$repo = "cultpodcasts/freedomtimes"
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\freedomtimes-keys\freedomtimes-upload.jks")) |
  gh secret set ANDROID_PRODUCTION_SIGNING_KEYSTORE_BASE64 --env play-release --repo $repo
gh secret set ANDROID_PRODUCTION_SIGNING_STORE_PASSWORD --env play-release --repo $repo
gh secret set ANDROID_PRODUCTION_SIGNING_KEY_ALIAS --env play-release --repo $repo
gh secret set ANDROID_PRODUCTION_SIGNING_KEY_PASSWORD --env play-release --repo $repo
# google-services.json for news.freedomtimes.app (Firebase console):
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\google-services.json")) |
  gh secret set PUSH_PRODUCTION_ANDROID_GOOGLE_SERVICES_JSON_BASE64 --env play-release --repo $repo
```

Until [#356](https://github.com/cultpodcasts/freedomtimes/issues/356) is merged, `scripts/set-github-secrets.ps1 -AllowProduction` still copies these names from `.env.dev` / `.env.production` to **repository** secrets. Do not put real values for them in either file.

### Versions and signing

**versionCode** is the workflow run number plus `VERSION_CODE_OFFSET` (100); `versionName` is still set by hand in `build.gradle`. Renaming the workflow **file** restarts the run number (changing only its `name:` does not), so raise the offset if you do. Re-running a run keeps its number: once Play has that versionCode, start a new run instead.

The job sets `ANDROID_REQUIRE_PRODUCTION_SIGNING=true`, so Gradle fails instead of falling back to another key, and it checks that the bundle's certificate matches the upload keystore. The run summary shows that certificate's SHA-256. Store installs are signed by Play's **app signing key**, not this one (see [Play App Signing caveat](#do-you-need-a-new-sha-in-assetlinksjson)).

## Local publish

To build and sideload locally, from the repo root:

```powershell
# EmDash / magic-link tests against production host (recommended for prod Outlook links)
.\scripts\build-android-capacitor.ps1 -BuildType Debug -Target Production

# Or bake the staging URL (the app still opens production until switched, #149)
.\scripts\build-android-capacitor.ps1 -BuildType Debug -Target Staging

adb install -r .\web\android\app\build\outputs\apk\debug\app-debug.apk
```

`-Target` only sets `CAPACITOR_SERVER_URL`; both values build the same switchable Android app, which opens production first (use the in-app switch, #149, to reach staging). App Links verification for a `https://freedomtimes.news/...` VIEW always checks **production** `/.well-known/assetlinks.json`, regardless of `-Target`.

## Pull-to-refresh (#150)

In the Android app, pulling down at the very top of any page reloads it and shows the standard Material spinner. This works on the homepage, articles and EmDash admin/editor pages.

- **How:** `MainActivity` calls `WebViewPullToRefresh.install`. That wraps Capacitor's WebView in a native `SwipeRefreshLayout`, and `webView.reload()` reloads the **current URL on its own origin**. So the reload follows whichever host the app is on (staging or production, #149) and gets fresh HTML within the site's normal HTTP cache rules. The Android app doesn't register the service worker.
- **When a pull is allowed:** the page guard `android/app/src/main/res/raw/ft_pull_to_refresh_guard.js` is injected into the top frame. On each `touchstart` it reports, without blocking the touch, whether the pull may start. It must be a single finger and the page must be at the top. The touch must not be inside:
  - an inner scroller that isn't at its own top;
  - an iframe, video, canvas, textarea, select, range slider or contenteditable;
  - an element with `touch-action` that doesn't allow vertical panning;
  - full screen, a text selection, or an element marked `data-ft-no-pull-refresh`.

  A pull is also blocked while an editor or form field has focus (text inputs, textarea, select, contenteditable, a focused iframe), so a reload can't throw away unsaved work.

  With no report (for example a touch inside a cross-origin embed), the WebView keeps the gesture. A gesture that starts mid-page never turns into a refresh.
- **Offline:** if Android reports no network, the page stays as it is and a short "You're offline" message appears (needs `ACCESS_NETWORK_STATE`, a normal permission with no prompt). If a reload never reports loaded, the spinner stops after 15 s.
- **Opt out:** add `data-ft-no-pull-refresh` to an element whose own vertical drag should never refresh (for example a future drag-to-reorder list).
- **Tests:** `npx tsx --test scripts/test-android-pull-to-refresh.mts` (guard behaviour and native wiring) and `./gradlew testDebugUnitTest` (`PullToRefreshPolicyTest`), both run by `capacitor-android.yml`. The touch feel still needs a check on a real device.

## Staging / production switch (#149)

Editors can point an installed Android app at staging and back without reinstalling.

- **Where:** signed-in admins and editors (not `staging-reader`) see **App environment** in the site menu, in the Android app only. The page `/app-environment` is server-gated to Auth0 `admin` or `editor` (`requireAdminPageSession` with `hasEditorialRole`, the same signed ID-token check as the other staff tools). No session goes to sign-in; `staging-reader` and any other role get `/?denied=1`. Anonymous readers never get the link or the page. The page is `noindex`, `no-store`, and denied by the page cache.
- **Why this gating:** the role is checked on the server from the verified Auth0 ID token, not in page JavaScript. The native side also refuses `NativeAppConfig.requestEnvironmentSwitch` unless the WebView is on `/app-environment` on the app's active origin (`AppEnvironmentPolicy.isSwitchRequestAllowed`), so script on a reader page can't trigger it, and a native confirm dialog still needs a tap. Switching back to production is always allowed from the STAGING strip.
- **Default and persistence:** the choice is stored in app `SharedPreferences` (`ft_app_environment`). Nothing stored means production. It survives restarts and app updates; clearing app data or reinstalling resets it to production.
- **How the site changes:** Capacitor injects its native bridge only into its configured `server.url`, so the app can't just navigate there. Before `BridgeActivity` creates the bridge, `AppEnvironmentConfig` copies the synced `assets/capacitor.config.json` with only `server.url` replaced and loads that copy. A switch saves the choice and restarts the app in a fresh task. A local dev build whose URL is not a Freedom Times origin keeps its URL and has no switch.
- **Staging lock unchanged:** the switch just loads `https://staging.freedomtimes.news`. The Secure Access wall, Auth0 sign-in, `noindex` and robots on staging are unchanged and still apply.
- **STAGING indicator:** a native red **STAGING** strip sits above the WebView, outside the page, so no page can hide it. It shows on every staging screen (reader pages, admin, the Secure Access wall, EmDash login), and the page area moves down by its height. It follows the URL actually loading, so a staging App Link opened in a production-set app is marked too; production shows nothing. It has no close control. Tapping it offers **Switch to production**. Limitation: the Auth0 hosted sign-in opens in a browser tab outside the app, which the strip can't cover.
- **Push never crosses environments:** staging and production share one Firebase project, so one FCM token would be valid in both sites' subscription tables. Before a switch the app deletes its FCM token (`FirebaseMessaging.deleteToken`). The old site's row is then dead: FCM answers `UNREGISTERED` and the scheduler deactivates it on its next send. On the new site, if notification permission is granted, the normal page-load registration (`ensureNativePushRegistration`) gets a new token and stores it with that site only. If the token can't be deleted (for example offline), the switch is cancelled and nothing changes. An editor on staging gets only staging notifications, and production notifications come back after switching back.
- **Tests:** `./gradlew testDebugUnitTest` (`AppEnvironmentPolicyTest`: default, host matching, indicator rule, request gate) and `npx tsx --test scripts/test-android-app-environment.mts` (page view logic, server gate, native wiring, push reset order). Both run in `capacitor-android.yml`.

## Newsletter in the app (#327)

- **Signup link:** it is in the website (the footer of staging builds made with `FT_NEWSLETTER=on`, added by PR #263), so the app shows it like any browser. The STAGING strip has no newsletter link.
- **Email links (decided 31 Dec 2026: open in the app):** confirm and unsubscribe links (`/newsletter?token=...`, `/newsletter?unsubscribe=...`) load in the app (`MainActivity.openEmailLink`, `NewsletterPolicy`).
  - **One-click unsubscribe address** (`/_emdash/api/plugins/emdash-newsletter/unsubscribe?token=...`): the app opens the matching `/newsletter?unsubscribe=...` page instead. On locked staging the address answers 401 without a session, with no way to sign in, and a GET of it only redirects to that page.
  - **Sign-in:** the link loads in the app whichever site the app is set to, because Capacitor injects its bridge on both sites (`server.allowNavigation`). Signed out on staging, the login wall keeps the link and the site returns to it after sign-in (`?next=`, #271).
  - **A link for the other site:** the STAGING strip follows the page on screen. Production has no newsletter until #232.
- **iOS:** the iOS app registers no universal links or URL scheme, so email links never open it, and it has no staging strip.
- **Tests:** `./gradlew testDebugUnitTest` (`NewsletterPolicyTest`).

## Offline page (#350)

When the main page can't load (no network, DNS failure, connection refused), the app shows the bundled `web/cap-web/offline.html` ("You're offline", **Try again**) instead of the WebView's error page.

- **Config:** `server.errorPath` in `web/capacitor.config.ts` (left out of an iOS-only sync). The staging/production copy of the config (#149) keeps it.
- **Try again:** a plain link to `ft-retry`, which `OfflinePageWebViewClient` accepts only from the offline page's main frame. It loads the Freedom Times page or link that failed, else the chosen site's start page. A link the site opens itself isn't loaded again, so it isn't opened twice: the launch link (`getLaunchUrl()`), and an App Link that arrived while the offline or another site's page was showing (the kept `appUrlOpen` event). Pull-to-refresh on the offline page does the same.
- **Back:** on the offline page it leaves the app; from a later page it skips over the offline page (`OfflinePageBack`).
- **HTTP errors** (404, 403, 5xx) are not "offline": the site's own response is shown. Capacitor's default would replace those with the error page too.
- **Tests:** `./gradlew testDebugUnitTest` (`OfflinePagePolicyTest`). The page itself needs a check on a device or emulator with the network off.

## Signing notes

- **Debug:** uses **`ANDROID_STAGING_SIGNING_*`** from repo-root `.env.dev` when all four are set; otherwise the default debug keystore (`%USERPROFILE%\.android\debug.keystore`).
- **Release:** uses **`ANDROID_PRODUCTION_SIGNING_*`** when all four are set; if not, **falls back to the same staging keystore** as debug so local `assembleRelease` produces a signed **`app-release.apk`** you can `adb install`. If neither staging nor production signing is configured, release stays **unsigned** (`app-release-unsigned.apk`) and install fails with errors like `INSTALL_PARSE_FAILED_NO_CERTIFICATES`.

### Do you need a new SHA in `assetlinks.json`?

**Yes if** the APK you install is signed with a cert whose SHA-256 is not already listed. **No new fingerprint is required** for the usual local path on this machine:

| Local signing situation | SHA-256 (already in assetlinks?) |
|-------------------------|----------------------------------|
| `.env.dev` has all four `ANDROID_STAGING_SIGNING_*` → debug **and** release (no prod keystore) use staging cert | `D9:A6:A7:73:…:14:60` — **yes** |
| Fallback default `~/.android/debug.keystore` (no staging secrets) | `7E:D8:41:B4:…:6B:1E` — **yes** (this workstation's debug cert matches) |
| Future `ANDROID_PRODUCTION_SIGNING_*` or Play App Signing cert | **must add** that SHA, then deploy Worker so `https://freedomtimes.news/.well-known/assetlinks.json` serves it |

Verified 2026-07-18: operator `.env.dev` has staging signing configured (so local `assembleDebug` signs with staging, not the debug keystore). Both fingerprints are already published in `assetlinks.json.ts`.

### Digital Asset Links (`assetlinks.json`)

`GET https://freedomtimes.news/.well-known/assetlinks.json` (and staging) publishes package `news.freedomtimes.app` with SHA-256 fingerprints for the default debug keystore and the staging signing cert (`ANDROID_STAGING_SIGNING_*` in repo-root `.env.dev`).

**CI / sideload APK (verified):** The Capacitor Android workflow only builds **debug** APKs signed with staging secrets (`ANDROID_STAGING_SIGNING_*`). A checked artifact — run [`24776062850`](https://github.com/cultpodcasts/freedomtimes/actions/runs/24776062850), artifact `capacitor-android-debug-apk` (2026-04-22) — fingerprints as:

| Field | Value |
|-------|--------|
| Signer DN | `CN=Freedom Times Staging, OU=Engineering, O=Freedom Times, L=London, ST=London, C=GB` |
| SHA-256 | `D9:A6:A7:73:0F:F0:6F:ED:F6:B3:41:0C:4A:F0:3A:48:58:71:63:8F:E3:49:C7:28:79:F5:12:98:B4:6F:14:60` |

That matches the staging fingerprint already in `web/src/pages/.well-known/assetlinks.json.ts`. Production-signed bundles come from [the release workflow](#release-bundle-for-google-play-349) once its secrets are set.

**When you later add a dedicated production/upload keystore:**

1. Create the key and set the secrets as in [One-time setup](#one-time-setup-repository-owner). Do not copy the upload key into `.env.dev`.
2. Extract SHA-256 (colon-separated, as keytool prints):

```powershell
# The release run summary shows it too:
keytool -list -v -keystore "$HOME\freedomtimes-keys\freedomtimes-upload.jks" -alias upload
```

3. Add that fingerprint to `sha256_cert_fingerprints` in `web/src/pages/.well-known/assetlinks.json.ts` and deploy the Worker.

**Play App Signing caveat:** If the app is published via Google Play with Play App Signing enabled, store-installed builds are signed with Google’s **app signing key**, not necessarily the upload key / CI staging key. Copy the **App signing key certificate** SHA-256 from Play Console → App integrity and add it as another fingerprint. Until then, DAL only covers sideload/CI builds signed with the staging (or future upload) key.

Until a distinct production/Play cert is added, release builds that fall back to the **staging** keystore already match the staging fingerprint listed there. DAL verifies HTTPS App Links (`android:autoVerify="true"`). Custom scheme `news.freedomtimes.app://` is used for Auth0 (`…/auth/callback`) and for EmDash Capacitor Android magic links (`…/auth/magic-link/verify`). EmDash magic-link **delivery** does not need DAL; **opening** `https://freedomtimes.news/_emdash/...` in the app does. See [EMDASH_CLOUDFLARE_EMAIL.md](./EMDASH_CLOUDFLARE_EMAIL.md).

### App Links (HTTPS) — what is registered

`web/android/app/src/main/AndroidManifest.xml` registers:

```text
https://freedomtimes.news/*
https://staging.freedomtimes.news/*
```

with `android:autoVerify="true"` (package `news.freedomtimes.app`). Capacitor `server.allowNavigation` includes both hosts. On open, [`native-auth-bridge.ts`](../src/lib/native-auth-bridge.ts) navigates the WebView to the launched URL (required so EmDash magic-link verify runs in-app).

Outlook Safe Links wrap the URL through `*.safelinks.protection.outlook.com` first; registration **cannot** claim that initial click. After Safe Links, if navigation is already inside Firefox, App Links will not pull the session into the WebView. Long-press / copy-unwrap / Gmail / `adb` tests are the reliable ways to exercise App Links. Details: [EMDASH_CLOUDFLARE_EMAIL.md](./EMDASH_CLOUDFLARE_EMAIL.md).

### Verify App Links on a device

**Local Production target checklist**

1. **APK** — rebuild with the updated `AndroidManifest` App Links filter (below). Sideload does not need a new SHA: local `assembleDebug` with `.env.dev` `ANDROID_STAGING_SIGNING_*` uses staging cert `D9:A6:…:14:60`, already listed in live `https://freedomtimes.news/.well-known/assetlinks.json`. **No Worker redeploy required for fingerprints.**
2. **WebView JS** — `-Target Production` loads `https://freedomtimes.news`. The `native-auth-bridge` App Link → verify-URL navigation ships with the **site Worker**. Deploy production web when you want that handler live; until then the APK may open on App Link but not navigate to `/_emdash/api/auth/magic-link/verify?token=…`. Also deploy the launch-URL dedupe fix so `/admin` after a successful magic link does not re-consume the token (see [EMDASH_CLOUDFLARE_EMAIL.md](./EMDASH_CLOUDFLARE_EMAIL.md) § `getLaunchUrl`).

```powershell
# From repo root — Production Cap URL + debug APK (staging-signed when .env.dev secrets set)
.\scripts\build-android-capacitor.ps1 -BuildType Debug -Target Production
adb install -r .\web\android\app\build\outputs\apk\debug\app-debug.apk

# Confirm DAL statements already live (no redeploy needed for SHA)
curl.exe -sS https://freedomtimes.news/.well-known/assetlinks.json

# After install: domain verification (Android 12+)
adb shell pm get-app-links news.freedomtimes.app

# Cold-open an *unwrapped* magic-link path (fresh unused token; Safe Links wrappers skip App Links).
# Reusing a token already opened in Firefox / prefetched by Safe Links → login?error=invalid_link.
# See EMDASH_CLOUDFLARE_EMAIL.md § single-use + Safe Links.
adb shell am start -a android.intent.action.VIEW -d "https://freedomtimes.news/_emdash/api/auth/magic-link/verify?token=YOUR_FRESH_TOKEN"
```

Also: [Google Digital Asset Links tester](https://developers.google.com/digital-asset-links/tools/generator) — statement list → `https://freedomtimes.news`, package `news.freedomtimes.app`, fingerprint matching the **installed** APK’s signer (staging/debug for sideloads; Play App Signing cert for store builds).

If verification is `none` / `legacy_failure`, fingerprints or package mismatch — fix `assetlinks.json` and redeploy the Worker, or reinstall with the matching keystore. Firefox may still prompt or prefer the browser until the link is verified and the user chooses “always open in Freedom Times.”


## Launcher icons from `favicon.svg`

Regenerate mipmap launcher PNGs after changing `web/public/favicon.svg`:

```powershell
cd web
npm run android:launcher-icons
```

Or pass `-RefreshLauncherIcons` to `build-android-capacitor.ps1` so icons refresh before sync.

## Manual parity (no script)

Equivalent steps:

```powershell
$env:JAVA_HOME = 'C:\Program Files\Android\openjdk\jdk-21.0.8'
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
$env:CAPACITOR_SERVER_URL = 'https://staging.freedomtimes.news'   # or https://freedomtimes.news
cd web
npm run cap:sync:android
cd android
.\gradlew.bat assembleDebug
```

## Related docs

- [LOCAL_DEV_REQUIREMENTS.md](../../LOCAL_DEV_REQUIREMENTS.md) — SDK, `google-services.json`, Java.
- [web/README.md](../README.md) — Capacitor spike commands and iOS notes.
