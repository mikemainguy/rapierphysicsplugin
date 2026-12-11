#!/usr/bin/env node
// Guards publish:all and publish:next: a plain version (1.2.3) may only go to
// npm's "latest" channel, and a prerelease (1.2.4-next.0) only to "next".
// Usage: node scripts/check-release-channel.mjs <latest|next> [version]
import { readFileSync } from 'node:fs';

/** Returns null when `version` may be published to `channel`, otherwise why not. */
export function releaseChannelProblem(channel, version) {
  const m = /^\d+\.\d+\.\d+(?:-([0-9A-Za-z.-]+))?$/.exec(version);
  if (!m) return `"${version}" is not a version like 1.2.3 or 1.2.3-next.0.`;
  const prerelease = m[1];
  if (channel === 'latest') {
    return prerelease
      ? `${version} is a prerelease. Publish it with "yarn publish:next", or set the version to ${version.split('-')[0]} for a stable release.`
      : null;
  }
  if (channel === 'next') {
    if (!prerelease) {
      const [major, minor, patch] = version.split('.').map(Number);
      return `${version} is a stable version. Set a prerelease of the release to come, such as ${major}.${minor}.${patch + 1}-next.0, or use "yarn publish:all".`;
    }
    if (!/^next\.\d+$/.test(prerelease)) return `${version}: prereleases for the next channel are named X.Y.Z-next.N.`;
    return null;
  }
  return `Unknown channel "${channel}". Use latest or next.`;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const channel = process.argv[2];
  const version = process.argv[3] ?? JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const problem = releaseChannelProblem(channel, version);
  if (problem) {
    console.error(`Not publishing: ${problem}`);
    process.exit(1);
  }
  console.log(`Publishing ${version} to the "${channel}" channel.`);
}
