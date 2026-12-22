import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Release fingerprints, not runtime versions. Keep appVersion for existing installations.
// 0cb195e -> 86701e2 changed only the native splash artwork. The installed splash stays in place.
const compatibleFingerprints = {
  '1.1.2': {
    android: [
      '15c1d38fd41e878ae17276133af612ddbe0d7302', // APK 15
      'b5ff192f0ab1b8a6f7c5f860bd46203134634678', // reviewed splash-only difference
    ],
    ios: [
      '40a24cccb64da5db17f4e3dcf11ebdd9f0bc5d3d', // iOS 16
      '8d01f9e9670608120fab1dca1d6faed0f070b235', // iOS 17, 18
    ],
  },
};

export function checkInputs({ GITHUB_REF, OTA_CHANNEL, OTA_PLATFORM, OTA_RUNTIME, OTA_ROLLOUT, OTA_MESSAGE }) {
  if (!((GITHUB_REF === 'refs/heads/main' && OTA_CHANNEL === 'production') ||
    (GITHUB_REF === 'refs/heads/dev' && OTA_CHANNEL === 'preview'))) {
    throw new Error('Select main for production or dev for preview.');
  }
  if (!['all', 'ios', 'android'].includes(OTA_PLATFORM)) throw new Error('Invalid OTA platform.');
  if (!/^\d+\.\d+\.\d+$/.test(OTA_RUNTIME)) throw new Error('Provide the target app version (X.Y.Z).');
  if (!/^(?:[1-9]\d?|100)$/.test(OTA_ROLLOUT)) throw new Error('Rollout must be an integer from 1 to 100.');
  if (!OTA_MESSAGE?.trim()) throw new Error('Describe the update.');
}

export function checkChannel(name, { currentPage: channel }) {
  const [branch] = channel?.updateBranches ?? [];
  const mapping = JSON.parse(channel?.branchMapping ?? '{}');
  if (channel?.name !== name || channel.isPaused !== false || channel.updateBranches?.length !== 1 ||
      !branch?.id || branch.name !== name || mapping.version !== 0 || mapping.data?.length !== 1 ||
      mapping.data[0].branchId !== branch.id || mapping.data[0].branchMappingLogic !== 'true') {
    throw new Error(`Expected an active ${name} channel mapped only to the ${name} branch.`);
  }
}

export function checkEnvironment(env) {
  const { OTA_CHANNEL, EXPO_PUBLIC_APP_ENV: mode } = env;
  if (!(mode === 'pro' || (OTA_CHANNEL === 'preview' && mode === 'dev'))) {
    throw new Error(`Check EXPO_PUBLIC_APP_ENV in the EAS ${OTA_CHANNEL} environment.`);
  }
  const key = mode === 'pro' ? 'EXPO_PUBLIC_API_BASE_URL_PRO' : 'EXPO_PUBLIC_API_BASE_URL_DEV';
  const address = env[key];
  const protocol = URL.canParse(address) ? new URL(address).protocol : null;
  if (protocol !== 'https:' && !(mode === 'dev' && protocol === 'http:')) {
    throw new Error(`Check ${key} in the EAS ${OTA_CHANNEL} environment.`);
  }
}

export async function checkNative(config, { OTA_PLATFORM, OTA_RUNTIME }, getHash) {
  const targets = OTA_PLATFORM === 'all' ? ['android', 'ios'] : [OTA_PLATFORM];
  if (config.version !== OTA_RUNTIME || config.runtimeVersion?.policy !== 'appVersion' ||
      !config.updates?.enabled || !config.extra?.eas?.projectId ||
      config.updates.url !== `https://u.expo.dev/${config.extra.eas.projectId}`) {
    throw new Error('Check the target app version, appVersion policy and Expo Updates configuration.');
  }
  for (const platform of targets) {
    const allowed = compatibleFingerprints[OTA_RUNTIME]?.[platform];
    if (!allowed || config[platform]?.runtimeVersion !== undefined) {
      throw new Error(`Missing native baseline or unexpected runtime override for ${platform} ${OTA_RUNTIME}.`);
    }
    const fingerprint = await getHash(platform);
    if (!allowed.includes(fingerprint)) {
      throw new Error(`Native changes detected for ${platform} ${OTA_RUNTIME} (${fingerprint}). Review the native build before publishing.`);
    }
    console.log(`Verified ${platform} ${OTA_RUNTIME} fingerprint ${fingerprint}`);
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, channel] = process.argv.slice(2);
  if (command === 'inputs') {
    checkInputs(process.env);
  } else if (command === 'channel') {
    const response = readFileSync(0, 'utf8').trim();
    if (!response) throw new Error(`Unable to read the EAS ${channel} channel. Check setup and access.`);
    checkChannel(channel, JSON.parse(response));
  } else if (command === 'native') {
    checkInputs(process.env);
    checkEnvironment(process.env);
    const cwd = fileURLToPath(new URL('../frontend/', import.meta.url));
    const require = createRequire(new URL('../frontend/package.json', import.meta.url));
    const { createProjectHashAsync } = require('expo/fingerprint');
    const config = execFileSync(process.execPath, [
      require.resolve('expo/bin/cli'), 'config', '--type', 'public', '--json',
    ], { cwd, encoding: 'utf8' });
    await checkNative(JSON.parse(config), process.env, platform => createProjectHashAsync(cwd, { platforms: [platform] }));
  } else {
    throw new Error('Expected inputs, channel or native.');
  }
}
