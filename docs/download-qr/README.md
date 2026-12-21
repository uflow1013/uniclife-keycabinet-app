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

3. GitHub Actions runs `Android release`, uses the EAS `apk` profile, and
   publishes the signed APK to the GitHub Release. The repository secret
   `EXPO_TOKEN` must contain an Expo access token with permission to build this
   project.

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

Production iOS and Android builds use the `production` channel. For compatible
JavaScript and asset fixes, follow the [OTA release and recovery procedure](../release-process.md).
Run **Publish EAS Update** on `dev` for preview and on `main` for production.
Select the installed app version and platform. The default production rollout
is 5%. The workflow checks CI, channel routing, the target environment and
the native fingerprint before publishing.

The app starts from its local copy and downloads compatible updates in the
background. Users can check for fixes under **Account → App settings → App updates**.
A downloaded fix runs on the next cold start or after an explicit restart when
no changes are pending. No new QR code is needed. New native capabilities,
permissions, icons and splash screens require new installation packages.

Keep production API configuration in EAS. Never include signing material or
`EXPO_TOKEN` in public variables or the repository.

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
