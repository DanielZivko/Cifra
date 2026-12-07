import { describe, expect, it } from 'vitest';
import {
  compareSemver,
  matchAssetForPlatform,
  type GitHubReleaseAsset,
} from '../src/core/updates/appUpdater';

describe('appUpdater (GitHub Releases)', () => {
  it('compares semver strings accurately with or without v prefix', () => {
    expect(compareSemver('v1.0.1', '1.0.0')).toBeGreaterThan(0);
    expect(compareSemver('v2.0.0', 'v1.9.9')).toBeGreaterThan(0);
    expect(compareSemver('v1.0.0', '1.0.0')).toBe(0);
    expect(compareSemver('1.0.0', 'v1.1.0')).toBeLessThan(0);
  });

  it('matches the right GitHub Release binary for macOS, Windows, Android, and iOS', () => {
    const assets: GitHubReleaseAsset[] = [
      { name: 'Cifra-macOS.zip', browser_download_url: 'https://example.com/mac.zip' },
      { name: 'Cifra-Windows-Setup.exe', browser_download_url: 'https://example.com/win.exe' },
      { name: 'Cifra-Android.apk', browser_download_url: 'https://example.com/app.apk' },
      { name: 'Cifra-iOS.ipa', browser_download_url: 'https://example.com/app.ipa' },
    ];

    expect(matchAssetForPlatform(assets, 'macos')?.name).toBe('Cifra-macOS.zip');
    expect(matchAssetForPlatform(assets, 'windows')?.name).toBe('Cifra-Windows-Setup.exe');
    expect(matchAssetForPlatform(assets, 'android')?.name).toBe('Cifra-Android.apk');
    expect(matchAssetForPlatform(assets, 'ios')?.name).toBe('Cifra-iOS.ipa');
    expect(matchAssetForPlatform(assets, 'web')).toBeUndefined();
  });
});
