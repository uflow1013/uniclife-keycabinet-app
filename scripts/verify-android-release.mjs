import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const assetName = 'uniclife-android.apk';
const releasesEndpoint = 'repos/{owner}/{repo}/releases';
const fingerprintPattern = /^(?:[a-f\d]{64}|(?:[a-f\d]{2}:){31}[a-f\d]{2})$/i;

function normalizeFingerprint(fingerprint) {
  return fingerprint.replaceAll(':', '').toLowerCase();
}

function readPolicy() {
  const config = new URL('../.github/android-release.json', import.meta.url);
  const { packageName, allowedSignerSha256 } = JSON.parse(readFileSync(config, 'utf8'));
  if (typeof packageName !== 'string' || !/^[a-z][\w]*(?:\.[a-z][\w]*)+$/i.test(packageName)) {
    throw new Error('android-release.json must define a valid packageName.');
  }
  if (!Array.isArray(allowedSignerSha256) || allowedSignerSha256.length === 0 ||
      !allowedSignerSha256.every((digest) => typeof digest === 'string' && fingerprintPattern.test(digest))) {
    throw new Error('android-release.json must list one or more SHA-256 certificate fingerprints.');
  }
  return { packageName, allowedSigners: new Set(allowedSignerSha256.map(normalizeFingerprint)) };
}

function readCommand(command, args, description) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  } catch (error) {
    throw new Error(`${description}: ${error.stderr?.trim() || error.message}`);
  }
}

function readApkMetadata(apk, label) {
  const badging = readCommand('aapt', ['dump', 'badging', apk], `Could not read ${label}`);
  const metadata = /^package: name='([^']+)' versionCode='(\d+)'/m.exec(badging);
  const versionCode = Number(metadata?.[2]);
  if (!metadata || !Number.isSafeInteger(versionCode) || versionCode <= 0) {
    throw new Error(`Could not read a valid package name and versionCode from ${label}.`);
  }
  return { packageName: metadata[1], versionCode };
}

function readApkSigners(apk) {
  const output = readCommand('apksigner', ['verify', '--print-certs', apk], 'APK signature verification failed');
  const digests = [...output.matchAll(/^Signer #\d+ certificate SHA-256 digest:\s*([a-f\d]{64})\s*$/gim)];
  if (digests.length === 0) {
    throw new Error('No signing certificate was found in the verified APK.');
  }
  return digests.map((match) => normalizeFingerprint(match[1]));
}

function findPreviousApk() {
  const output = readCommand('gh', ['api', '--paginate', '--slurp', `${releasesEndpoint}?per_page=100`],
    'Could not list GitHub releases');
  const pages = JSON.parse(output);
  if (!Array.isArray(pages) || pages.length === 0 || !pages.every(Array.isArray)) {
    throw new Error('GitHub did not return release history in the expected format.');
  }

  const apks = pages.flat()
    .filter((release) => !release.draft && !release.prerelease)
    .flatMap((release) => release.assets.filter((asset) => asset.name === assetName).map((asset) => {
      // Assets can be uploaded to drafts or replaced on an already published release.
      const publishedAt = Math.max(Date.parse(release.published_at), Date.parse(asset.created_at));
      if (!Number.isFinite(publishedAt) || !Number.isSafeInteger(asset.id) || asset.id <= 0) {
        throw new Error(`Could not determine when the APK for ${release.tag_name} was published.`);
      }
      return { asset, tag: release.tag_name, publishedAt };
    }));

  return apks.sort((left, right) => right.publishedAt - left.publishedAt || right.asset.id - left.asset.id)[0];
}

function readPreviousVersionCode({ asset, tag }) {
  if (asset.state !== 'uploaded' || !Number.isSafeInteger(asset.size) || asset.size <= 0) {
    throw new Error(`The previous APK for ${tag} was not fully uploaded.`);
  }

  const directory = mkdtempSync(join(tmpdir(), 'uniclife-android-release-'));
  try {
    const apk = join(directory, assetName);
    const file = openSync(apk, 'w');
    try {
      execFileSync('gh', ['api', '-H', 'Accept: application/octet-stream', `${releasesEndpoint}/assets/${asset.id}`], {
        stdio: ['ignore', file, 'pipe'],
      });
    } catch (error) {
      throw new Error(`Could not download the previous APK for ${tag}: ${error.stderr?.toString().trim() || error.message}`);
    } finally {
      closeSync(file);
    }
    if (statSync(apk).size !== asset.size) {
      throw new Error(`The downloaded APK for ${tag} does not match the published asset size.`);
    }
    return readApkMetadata(apk, `the previous APK for ${tag}`).versionCode;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function verifyRelease(apk) {
  const policy = readPolicy();
  const { packageName, versionCode } = readApkMetadata(apk, 'the new APK');
  if (packageName !== policy.packageName) {
    throw new Error(`APK package name ${packageName} does not match ${policy.packageName}.`);
  }

  const unexpectedSigners = readApkSigners(apk).filter((digest) => !policy.allowedSigners.has(digest));
  if (unexpectedSigners.length > 0) {
    throw new Error(`APK signing certificate is not approved: ${unexpectedSigners.join(', ')}.`);
  }

  const previousApk = findPreviousApk();
  if (previousApk) {
    const previousVersionCode = readPreviousVersionCode(previousApk);
    if (versionCode <= previousVersionCode) {
      throw new Error(`APK versionCode ${versionCode} must be greater than ${previousVersionCode} (${previousApk.tag}).`);
    }
    console.log(`APK versionCode ${versionCode} is greater than ${previousVersionCode} (${previousApk.tag}).`);
  } else {
    console.log('No previous published APK was found. Checking package and signature for the first release.');
  }
  console.log(`APK checks passed for ${packageName} (versionCode ${versionCode}).`);
}

try {
  const [apk] = process.argv.slice(2);
  if (!apk) throw new Error('Usage: node scripts/verify-android-release.mjs <apk-path>');
  verifyRelease(apk);
} catch (error) {
  console.error(`Android release blocked: ${error.message}`);
  process.exitCode = 1;
}
