import assert from 'node:assert/strict';
import test from 'node:test';
import { checkChannel, checkEnvironment, checkInputs, checkNative } from './check-ota.mjs';

const inputs = {
  GITHUB_REF: 'refs/heads/main',
  OTA_CHANNEL: 'production',
  OTA_RUNTIME: '1.1.2',
  OTA_PLATFORM: 'all',
  OTA_ROLLOUT: '5',
  OTA_MESSAGE: 'Fix layout',
};

const config = {
  version: '1.1.2',
  runtimeVersion: { policy: 'appVersion' },
  updates: { enabled: true, url: 'https://u.expo.dev/example' },
  extra: { eas: { projectId: 'example' } },
};

const fingerprints = {
  android: 'b5ff192f0ab1b8a6f7c5f860bd46203134634678',
  ios: '8d01f9e9670608120fab1dca1d6faed0f070b235',
};

test('only dev → preview and main → production are allowed', () => {
  checkInputs(inputs);
  checkInputs({ ...inputs, GITHUB_REF: 'refs/heads/dev', OTA_CHANNEL: 'preview', OTA_ROLLOUT: '100' });
  for (const override of [
    { GITHUB_REF: 'refs/heads/dev' }, { GITHUB_REF: 'refs/tags/main' }, { OTA_CHANNEL: 'preview' },
    { OTA_PLATFORM: 'web' }, { OTA_RUNTIME: 'latest' }, { OTA_MESSAGE: '  ' },
    ...['0', '5.5', '101', ''].map(OTA_ROLLOUT => ({ OTA_ROLLOUT })),
  ]) assert.throws(() => checkInputs({ ...inputs, ...override }));
});

test('missing, paused, redirected and split channels cannot receive a release', () => {
  const mapping = { version: 0, data: [{ branchId: 'a', branchMappingLogic: 'true' }] };
  const channel = {
    name: 'production', isPaused: false, branchMapping: JSON.stringify(mapping),
    updateBranches: [{ name: 'production', id: 'a' }],
  };
  const validate = overrides => checkChannel('production', { currentPage: { ...channel, ...overrides } });
  validate({});
  assert.throws(() => checkChannel('production', {}));
  assert.throws(() => validate({ isPaused: true }));
  assert.throws(() => validate({ updateBranches: [{ name: 'preview', id: 'a' }] }));
  assert.throws(() => validate({ updateBranches: [{ name: 'production', id: 'b' }] }));
  assert.throws(() => validate({ branchMapping: JSON.stringify({ ...mapping, data: [...mapping.data, ...mapping.data] }) }));
});

test('production requires pro and HTTPS, preview needs its own valid configuration', () => {
  const production = { OTA_CHANNEL: 'production', EXPO_PUBLIC_APP_ENV: 'pro', EXPO_PUBLIC_API_BASE_URL_PRO: 'https://example.invalid' };
  const preview = { OTA_CHANNEL: 'preview', EXPO_PUBLIC_APP_ENV: 'dev', EXPO_PUBLIC_API_BASE_URL_DEV: 'http://example.invalid' };
  checkEnvironment(production);
  checkEnvironment(preview);
  assert.throws(() => checkEnvironment({ OTA_CHANNEL: 'preview' }));
  assert.throws(() => checkEnvironment({ ...preview, OTA_CHANNEL: 'production' }));
  assert.throws(() => checkEnvironment({ ...production, EXPO_PUBLIC_API_BASE_URL_PRO: 'http://example.invalid' }));
  assert.throws(() => checkEnvironment({ ...preview, EXPO_PUBLIC_API_BASE_URL_DEV: '' }));
});

test('checks the resolved appVersion of the selected platform and rejects unknown baselines', async () => {
  const hash = platform => fingerprints[platform];
  await checkNative(config, inputs, hash);
  await checkNative(config, { ...inputs, OTA_PLATFORM: 'ios' }, platform => {
    assert.equal(platform, 'ios');
    return hash(platform);
  });
  await assert.rejects(checkNative({ ...config, version: '1.0.0' }, inputs, hash));
  await assert.rejects(checkNative({ ...config, version: '1.2.0' }, { ...inputs, OTA_RUNTIME: '1.2.0' }, hash));
  await assert.rejects(checkNative({ ...config, ios: { runtimeVersion: '1.0.0' } }, inputs, hash));
  await assert.rejects(checkNative({ ...config, updates: { enabled: false } }, inputs, hash));
  await assert.rejects(checkNative({ ...config, runtimeVersion: { policy: 'fingerprint' } }, inputs, hash));
});

test('a single changed platform blocks a combined update even with the same app version', async () => {
  for (const changed of ['android', 'ios']) {
    await assert.rejects(
      checkNative(config, inputs, platform => platform === changed ? 'unknown' : fingerprints[platform]),
      new RegExp('Native changes detected for ' + changed),
    );
  }
});
