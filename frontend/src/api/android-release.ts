import { z } from 'zod';

const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.literal(false),
  prerelease: z.literal(false),
  assets: z.array(z.object({ name: z.string(), state: z.string(), size: z.number() })),
});

const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const apkAssetName = 'uniclife-android.apk';

export async function getAndroidApkUpdate(repository: string, installedVersion: string): Promise<string | null> {
  if (!versionPattern.test(installedVersion) || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
      credentials: 'omit',
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`GitHub release check failed (${response.status})`);

    const release = releaseSchema.safeParse(await response.json());
    if (!release.success || !release.data.tag_name.startsWith('android-v')) return null;

    const latestVersion = release.data.tag_name.slice('android-v'.length);
    if (!versionPattern.test(latestVersion)) return null;

    const installedParts = installedVersion.split('.').map(Number);
    const latestParts = latestVersion.split('.').map(Number);
    const difference = latestParts.findIndex((part, index) => part !== installedParts[index]);
    if (difference === -1 || latestParts[difference] < installedParts[difference]) return null;

    const hasApk = release.data.assets.some(
      (asset) => asset.name === apkAssetName && asset.state === 'uploaded' && asset.size > 0,
    );
    return hasApk ? latestVersion : null;
  } finally {
    clearTimeout(timeout);
  }
}
