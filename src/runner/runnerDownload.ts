// Downloads the AL Runner build this ALchemist was tested with into the extension's own storage.
import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { NEWEST_TESTED_AL_RUNNER_VERSION as VERSION } from './runnerLocator';

export interface RunnerAsset {
  url: string;
  sha256: string;
  /** Its size, for the question before the download. */
  megabytes: number;
}

/** From SHA256SUMS of the VERSION release: change them together with NEWEST_TESTED_AL_RUNNER_VERSION. */
const BUILDS: Record<string, { file: string; sha256: string; megabytes: number }> = {
  'win32-x64': { file: 'x86_64-pc-windows-msvc.zip', megabytes: 18, sha256: '47e6c61d48ba9ba34db4398a37db2707ece53ca27b58ac97cdc1a11ca3789cea' },
  'linux-x64': { file: 'x86_64-unknown-linux-musl.tar.xz', megabytes: 14, sha256: 'c055339c9ec9db662bf0906dc8b74f856a1990b05494393f0c059a491890ba50' },
  'linux-arm64': { file: 'aarch64-unknown-linux-musl.tar.xz', megabytes: 11, sha256: '4b4bfd25d224cdb51beff14e57e05f4dec657915cb27ab959ca14266c19393fb' },
  'darwin-arm64': { file: 'aarch64-apple-darwin.tar.xz', megabytes: 11, sha256: 'c8e7d246b1f2e6bb779fba843ce716a41fa9f8bf186ca1a74868d0756e00eebd' },
};

/** The release file for a platform; undefined when the runner has no build for it. */
export function releaseAsset(platform: string = process.platform, arch: string = process.arch): RunnerAsset | undefined {
  const build = BUILDS[`${platform}-${arch}`];
  return build && {
    url: `https://github.com/aldevtools/BusinessCentral.AL.Runner/releases/download/v${VERSION}/al-runner-${VERSION}-${build.file}`,
    sha256: build.sha256, megabytes: build.megabytes,
  };
}

/** The folder of the downloaded runner under `root`, one per version. */
export const runnerDir = (root: string) => path.join(root, VERSION);

/** Windows has a tar that reads zip; the one of Git Bash, which may come first on PATH, does not. */
export const tarCommand = () =>
  process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

/** Downloads, checks and unpacks `asset`, and returns the runner's path. After an error or an abort nothing is left. */
export async function downloadRunner(
  root: string, asset: RunnerAsset, signal: AbortSignal, onPercent?: (percent: number) => void,
): Promise<string> {
  const dir = runnerDir(root);
  const exe = path.join(dir, process.platform === 'win32' ? 'al-runner.exe' : 'al-runner');
  fs.mkdirSync(root, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  try {
    const data = await fetchFile(asset.url, signal, onPercent);
    if (crypto.createHash('sha256').update(data).digest('hex') !== asset.sha256) {
      throw new Error('The checksum of the downloaded file is wrong.');
    }
    fs.writeFileSync(path.join(tmp, 'archive'), data);
    // Relative names: no path of the user's ends up in tar's arguments.
    await promisify(cp.execFile)(tarCommand(), ['-xf', 'archive'], { cwd: tmp, signal });
    fs.rmSync(path.join(tmp, 'archive'));
    await moveInto(tmp, dir, exe);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
  removeOthers(root);
  return exe;
}

async function fetchFile(url: string, signal: AbortSignal, onPercent?: (percent: number) => void): Promise<Buffer> {
  const res = await fetch(url, { signal });
  if (!res.ok || !res.body) { throw new Error(`The server answered ${res.status} ${res.statusText}`.trim() + '.'); }
  const total = Number(res.headers.get('content-length'));
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    size += chunk.length;
    if (total) { onPercent?.(100 * size / total); }
  }
  return Buffer.concat(chunks);
}

/** Renames `from` to `to`. A virus scanner can hold a new exe for a moment; another window can have been first. */
async function moveInto(from: string, to: string, exe: string): Promise<void> {
  for (let attempt = 1; !fs.existsSync(exe); attempt++) {
    try {
      fs.renameSync(from, to);
    } catch (err) {
      if (attempt === 10) { throw err; }
      await new Promise(r => setTimeout(r, 300));
    }
  }
}

/** Removes the runners of other versions. One that is running stays. */
function removeOthers(root: string): void {
  for (const name of fs.readdirSync(root)) {
    // Another window's download that is on is not touched.
    if (name === VERSION || name.startsWith('tmp-')) { continue; }
    try { fs.rmSync(path.join(root, name), { recursive: true, force: true }); } catch { /* in use */ }
  }
}
