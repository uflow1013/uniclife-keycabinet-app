import { getAndroidApkUpdate } from '@/api/android-release';

const repository = 'example/keycabinet';
const apk = { name: 'uniclife-android.apk', state: 'uploaded', size: 1024 };
const release = {
  tag_name: 'android-v1.10.0',
  draft: false,
  prerelease: false,
  assets: [apk],
};

describe('getAndroidApkUpdate', () => {
  const originalFetch = global.fetch;
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  function serveRelease(body: unknown) {
    fetchMock.mockResolvedValue({ ok: true, json: async () => body });
  }

  it('returns a newer APK version using numeric version order', async () => {
    serveRelease(release);

    await expect(getAndroidApkUpdate(repository, '1.9.0')).resolves.toBe('1.10.0');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.github.com/repos/example/keycabinet/releases/latest');
  });

  it.each(['1.10.0', '1.10.1'])('ignores the release when %s is already installed', async (installedVersion) => {
    serveRelease(release);

    await expect(getAndroidApkUpdate(repository, installedVersion)).resolves.toBeNull();
  });

  it.each([
    ['a draft', { draft: true }],
    ['a prerelease', { prerelease: true }],
    ['a release without an Android version tag', { tag_name: 'v1.10.0' }],
    ['a release without the APK', { assets: [{ ...apk, name: 'source.zip' }] }],
    ['an APK that has not finished uploading', { assets: [{ ...apk, state: 'new' }] }],
    ['an empty APK', { assets: [{ ...apk, size: 0 }] }],
  ] as const)('ignores %s', async (_description, releaseFields) => {
    serveRelease({ ...release, ...releaseFields });

    await expect(getAndroidApkUpdate(repository, '1.9.0')).resolves.toBeNull();
  });

  it('skips the request if the installed version cannot be compared', async () => {
    await expect(getAndroidApkUpdate(repository, 'preview')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects if the network fails', async () => {
    fetchMock.mockRejectedValue(new Error('network disconnected'));

    await expect(getAndroidApkUpdate(repository, '1.9.0')).rejects.toThrow();
  });

  it('rejects if GitHub rate-limits the request', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 429 });

    await expect(getAndroidApkUpdate(repository, '1.9.0')).rejects.toThrow();
  });
});
