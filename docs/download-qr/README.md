# Download page, fixed QR code and Android release

Users scan one printed QR code. It opens the download page hosted on GitHub Pages,
and the page sends each visitor to the right place:

```text
QR code ──> https://uflow1013.github.io/uniclife-keycabinet-app/
                 ├─ iPhone  : https://apps.apple.com/app/id6809292074
                 └─ Android : /android/  ──> GitHub Release asset uniclife-android.apk
```

As long as the download page address stays the same, the QR code does not need
to change. Changing where a platform downloads from, or adding instructions,
only requires editing the page and merging to `main`.

The printed QR code is [uniclife-download-qr.png](./uniclife-download-qr.png).
The vector version for print is [uniclife-download-qr.svg](./uniclife-download-qr.svg).
Both encode:

```text
https://uflow1013.github.io/uniclife-keycabinet-app/
```

## Where the pages live

The pages are part of this repository, in [`site/`](../../site):

- `site/generate_download.py` holds all wording and links and generates the pages.
- `site/assets/` and `site/favicon.svg` are copied unchanged into the site.
- `site/dist/` is the generated output. It is git-ignored and never committed.

The generated site has the home page (picks the visitor's system and highlights
it), `/ios/`, `/android/`, and a Simplified Chinese copy of each under `zh-cn/`.
Privacy and Support links point at the separate legal site
(`https://uflow1013.github.io/uniclife-legal/`). When the Pages account or domain
changes, update `LEGAL_BASE` in `site/generate_download.py` and the URLs entered
in App Store Connect and Google Play Console. The old account's Pages URLs may
return 404 instead of redirecting.

Preview locally:

```bash
python3 -I site/generate_download.py
python3 -m http.server 4173 --directory site/dist
```

### Publishing

`.github/workflows/pages.yml` builds `site/` and deploys **only** `site/dist` to
GitHub Pages. It runs when a change under `site/` (or the workflow itself) reaches
`main`, or manually from **Actions → Deploy download site → Run workflow**. The
change itself goes through the normal pull request flow (`dev` then `main`).

One-time repository setting: **Settings → Pages → Build and deployment → Source:
GitHub Actions**. Do not use "Deploy from a branch": that would publish the whole
repository, including `docs/` and the `.ipa` build file stored there.

### Changing links

Edit the constants at the top of `site/generate_download.py`:

- `APP_STORE_URL`: `https://apps.apple.com/app/id6809292074`, using the app's
  Apple ID from `frontend/eas.json` (`submit.production.ios.ascAppId`). Both
  homepage languages link directly to this product page. Keep the URL free of
  country codes, version numbers and language parameters; later releases of the
  same app keep the same link. If cleared, the homepage links to the iPhone guide
  and the guide falls back to searching for `APP_STORE_SEARCH_NAME`.
- `ANDROID_APK_URL`: the GitHub Release `latest` asset. Change it only if the APK
  moves to another host.

## Android release (APK)

The APK is built by GitHub Actions and published to this repository's Releases.
The release workflow always uploads it with the exact asset name
`uniclife-android.apk`. GitHub's `latest` redirect therefore always reaches the
newest non-draft, non-prerelease release, so the download page never needs a
version number.

1. Update `frontend/app.json`'s `expo.version` (for example `1.0.0`), and merge
   the change to `main` through the repository's normal pull request process.
2. Create and push the matching tag from the release commit:

   ```bash
   git tag android-v1.0.0
   git push origin android-v1.0.0
   ```

3. GitHub Actions runs `Android release` and uses the EAS `apk` profile. The
   repository secret `EXPO_TOKEN` must contain an Expo access token with
   permission to build this project.
4. The workflow verifies the downloaded APK before publishing it to GitHub
   Releases. It checks the package name, verifies the APK signature with
   `apksigner`, and compares the signer certificate's SHA-256 fingerprint against
   the allowed fingerprints. The APK's `versionCode` must exceed that of the
   most recently published `uniclife-android.apk` from a non-draft,
   non-prerelease GitHub Release. An APK already published under the same tag can
   be the comparison baseline. If no published APK exists, the first release
   must pass the package and signature checks. Failure to read the release
   history or inspect the previous APK stops publishing.

### Maintaining the APK release checks

The expected `packageName` and the list of allowed certificate fingerprints
(`allowedSignerSha256`) live in
[.github/android-release.json](../../.github/android-release.json). The list
holds public SHA-256 certificate fingerprints. Keep the keystore, private key,
and passwords in EAS Credentials. A maintainer taking over releases can continue
using the existing EAS signing key.

When a signing change is needed, verify the new certificate in Google Play
Console's Android developer verification page and check that the change supports
updates for existing installations. Use `apksigner verify --print-certs` on a
signed APK to read its certificate SHA-256 digest. Update the allowed fingerprint
list through the normal pull request flow (`dev` then `main`) before tagging the
release.

To check an existing APK locally, sign in to `gh`, put Android SDK Build Tools
`aapt` and `apksigner` on `PATH`, and run the following command from the
repository root.

```bash
node scripts/verify-android-release.mjs /path/to/new.apk
```

The command reads GitHub release history and checks the APK locally.

This repository must stay publicly readable. If it is made private, anonymous
visitors can no longer download the APK; set `ANDROID_APK_URL` in
`site/generate_download.py` to a public CDN or download endpoint instead.

## iPhone

The homepage's "Open in App Store" button goes directly to
`https://apps.apple.com/app/id6809292074`. The existing `/ios/` and `/ios/zh-cn/`
guides also offer that same button for visitors using a saved guide URL.

The link identifies the app, not an individual release. A new version submitted
under the same App Store Connect app record does not require updating this URL
or the printed QR code. Apple determines the storefront; the website language
does not choose a country. The available version and ability to download depend
on the customer's Apple Account country/region, the app's distribution settings
and device compatibility. A country-neutral link does not make the app available
in regions that have not been enabled for distribution. Manage those regions in
App Store Connect under **Pricing and Availability → App Availability**; see
[Apple's availability documentation](https://developer.apple.com/help/app-store-connect/manage-your-apps-availability/manage-availability-for-your-app-on-the-app-store/).

TestFlight links are invitation-based and should not be used on the public page.
Publishing a new iOS version is done with EAS Build and Submit, then App Store
review; see [../release-process.md](../release-process.md).

## Updates without scanning again

The production APK is configured for EAS Update on the `production` channel.
JavaScript and bundled asset changes can be published from GitHub Actions using
`Publish EAS Update` and its message input, or locally from `frontend/`:

```bash
pnpm dlx eas-cli@latest update \
  --channel production \
  --message "Describe the update" \
  --environment production
```

Installed release builds check this channel on launch, download a compatible
update, and apply it on the next launch. Users keep the same installed app and
do not scan the QR code again. Native changes (permissions, native modules,
package name, or an SDK upgrade) still require a new `android-vX.Y.Z` APK
release; the `appVersion` runtime policy prevents an OTA update from being
applied to an incompatible native binary.

Keep `EXPO_PUBLIC_API_BASE_URL_PRO` and the other public production variables in
the EAS `production` environment. Never put `EXPO_TOKEN` or signing material in
the repository or in an `EXPO_PUBLIC_*` variable.

## Regenerating the QR code

Only needed if the download page address changes (default is the Pages address above):

```bash
pnpm download:qr
```

To generate a QR code for another address:

```bash
DOWNLOAD_PAGE_URL=https://example.com/ \
  pnpm download:qr
```
