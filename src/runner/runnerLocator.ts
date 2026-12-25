import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Finds an AL Runner v3 binary: the configured one, the downloaded one, or one on PATH. */

/** The oldest build ALchemist was verified against. Older alphas refuse requests it sends. */
export const MIN_AL_RUNNER_VERSION = '3.0.0-alpha.18';
/** The newest build ALchemist was verified against. The alpha protocol can change after it. */
export const NEWEST_TESTED_AL_RUNNER_VERSION = '3.0.0-alpha.18';
export const INSTALL_GUIDE_URL = 'https://aldev.tools/al-runner/';

/** What to say about a runner newer than the newest tested one; undefined for every other. */
export function untestedNote(version: string | undefined): string | undefined {
  if (!version || compareSemver(version, NEWEST_TESTED_AL_RUNNER_VERSION) <= 0) { return undefined; }
  return `AL Runner ${version} is newer than ${NEWEST_TESTED_AL_RUNNER_VERSION}, the newest one this ALchemist was tested with. If runs fail, update ALchemist.`;
}

/** Negative when a < b, 0 when equal, positive when a > b, by semver precedence (`3.0.0-alpha.9` < `3.0.0-alpha.16` < `3.0.0`). */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const dash = v.indexOf('-');
    const core = (dash < 0 ? v : v.slice(0, dash)).split('.');
    return {
      core: [0, 1, 2].map(i => parseInt(core[i], 10) || 0),
      pre: dash < 0 ? undefined : v.slice(dash + 1).split('.'),
    };
  };
  const x = parse(a), y = parse(b);
  const core = (x.core[0] - y.core[0]) || (x.core[1] - y.core[1]) || (x.core[2] - y.core[2]);
  if (core !== 0 || (!x.pre && !y.pre)) { return core; }
  if (!x.pre) { return 1; }
  if (!y.pre) { return -1; }
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    const numeric = /^\d+$/.test(p) && /^\d+$/.test(q);
    const diff = numeric ? Number(p) - Number(q) : p.localeCompare(q);
    if (diff !== 0) { return diff; }
  }
  return x.pre.length - y.pre.length;
}

/** The version on the first line of `al-runner --version`. v3 lists other PATH copies on later lines. */
export function parseRunnerVersion(stdout: string): string | undefined {
  const match = stdout.split(/\r?\n/, 1)[0].match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/);
  return match ? match[1] : undefined;
}

type Exec = (file: string, args: string[]) => Promise<string>;

/** stdout of `file`, or '' when it fails. No shell, as `serve` is started: a path that passes here starts there. */
const execFile: Exec = (file, args) => new Promise((resolve) => {
  try {
    cp.execFile(file, args, { env: { ...process.env, ALRUNNER_NO_PATH_NOTE: '1' } }, (err, out) => resolve(err ? '' : out));
  } catch {
    // Windows throws for a .cmd or .bat: it starts only through a shell.
    resolve('');
  }
});

/**
 * Every `al-runner` in the folders of `pathVar`, in its order, with each extension of `exts` (`['']` off Windows).
 * Read from the file system: `where` prints in the console's code page, which loses letters outside ASCII.
 */
export function runnersOnPath(pathVar: string, exts: string[]): string[] {
  const found = new Set<string>();
  for (const entry of pathVar.split(path.delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) { continue; }
    for (const ext of exts) {
      const file = path.join(dir, `al-runner${ext}`);
      // An entry no file can be under (bad characters, no access) holds no runner.
      try { if (fs.statSync(file).isFile()) { found.add(file); } } catch { /* not there */ }
    }
  }
  return [...found];
}

/** `downloadDir`, then PATH, then where the runner's install script puts it without adding it to PATH. */
export function searchPath(downloadDir?: string): string {
  const scriptDir = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'alrunner', 'bin')
    : path.join(os.homedir(), '.local', 'bin');
  return [downloadDir, process.env.PATH, scriptDir].filter(Boolean).join(path.delimiter);
}

/** The runners in the folders of `searchPath`. */
export const findRunners = (downloadDir?: string) => runnersOnPath(
  searchPath(downloadDir),
  process.platform === 'win32' ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';').filter(e => e) : [''],
);

export class RunnerLocator {
  private resolvedPath: string | undefined;

  /** `configuredPath` returns `alchemist.alRunnerPath` or `ALCHEMIST_RUNNER_PATH`, or ''. `onPath` lists every `al-runner` on PATH, in PATH order. */
  constructor(
    private readonly configuredPath: () => string,
    private readonly exec: Exec = execFile,
    private readonly onPath: () => string[] = findRunners,
  ) {}

  private resolvedVersion: string | undefined;

  getPath(): string | undefined {
    return this.resolvedPath;
  }

  /** The version of the runner `locate` found. */
  getVersion(): string | undefined {
    return this.resolvedVersion;
  }

  /** The runner path. Throws with a message for the user when no v3 runner is found. */
  async locate(): Promise<string> {
    const needs = `ALchemist needs AL Runner ${MIN_AL_RUNNER_VERSION} or newer`;
    const configured = this.configuredPath();
    if (configured) {
      const version = await this.versionOf(configured);
      if (!version) {
        throw new Error(`Could not read the version of the configured AL Runner at ${configured}. ${needs}.`);
      }
      if (compareSemver(version, MIN_AL_RUNNER_VERSION) < 0) {
        throw new Error(`The configured AL Runner at ${configured} is version ${version}. ${needs}.`);
      }
      this.resolvedVersion = version;
      return (this.resolvedPath = configured);
    }

    const tooOld: string[] = [];
    // Every copy is tried: a v2 dotnet tool may sit before the v3 binary.
    for (const candidate of this.onPath()) {
      const version = await this.versionOf(candidate);
      if (!version) { continue; }
      if (compareSemver(version, MIN_AL_RUNNER_VERSION) >= 0) {
        this.resolvedVersion = version;
        return (this.resolvedPath = candidate);
      }
      tooOld.push(`${candidate} (${version})`);
    }
    const found = tooOld.length > 0 ? `Found only ${tooOld.join(', ')}. ` : 'al-runner was not found on PATH. ';
    throw new Error(
      `${found}${needs}. Install it (${INSTALL_GUIDE_URL}) or set alchemist.alRunnerPath.`,
    );
  }

  private async versionOf(runnerPath: string): Promise<string | undefined> {
    return parseRunnerVersion(await this.exec(runnerPath, ['--version']));
  }
}
