import * as cp from 'child_process';

/** Finds an AL Runner v3 binary. ALchemist installs nothing: the user provides the runner. */

export const MIN_AL_RUNNER_VERSION = '3.0.0';
export const INSTALL_GUIDE_URL = 'https://aldev.tools/al-runner/';

/** Negative when a < b, 0 when equal, positive when a > b. Pre-release suffixes are ignored. */
export function compareSemver(a: string, b: string): number {
  const parts = (v: string) => {
    const [major, minor, patch] = v.split('-')[0].split('.');
    return [major, minor, patch].map(n => parseInt(n, 10) || 0);
  };
  const [aMajor, aMinor, aPatch] = parts(a);
  const [bMajor, bMinor, bPatch] = parts(b);
  return (aMajor - bMajor) || (aMinor - bMinor) || (aPatch - bPatch);
}

/** The version on the first line of `al-runner --version`. v3 lists other PATH copies on later lines. */
export function parseRunnerVersion(stdout: string): string | undefined {
  const match = stdout.split(/\r?\n/, 1)[0].match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/);
  return match ? match[1] : undefined;
}

type Exec = (cmd: string) => Promise<string>;

/** stdout of `cmd`, or '' when it fails. */
const shellExec: Exec = (cmd) => new Promise((resolve) => {
  cp.exec(cmd, { env: { ...process.env, ALRUNNER_NO_PATH_NOTE: '1' } }, (err, out) => resolve(err ? '' : out));
});

export class RunnerLocator {
  private resolvedPath: string | undefined;

  /** `configuredPath` returns `alchemist.alRunnerPath` or `ALCHEMIST_RUNNER_PATH`, or ''. */
  constructor(
    private readonly configuredPath: () => string,
    private readonly exec: Exec = shellExec,
  ) {}

  getPath(): string | undefined {
    return this.resolvedPath;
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
      return (this.resolvedPath = configured);
    }

    const tooOld: string[] = [];
    for (const candidate of await this.pathCandidates()) {
      const version = await this.versionOf(candidate);
      if (!version) { continue; }
      if (compareSemver(version, MIN_AL_RUNNER_VERSION) >= 0) {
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
    return parseRunnerVersion(await this.exec(`"${runnerPath}" --version`));
  }

  /** Every `al-runner` on PATH, in PATH order: a v2 dotnet tool may sit before the v3 binary. */
  private async pathCandidates(): Promise<string[]> {
    const cmd = process.platform === 'win32' ? 'where' : 'which -a';
    const out = await this.exec(`${cmd} al-runner`);
    return out.split(/\r?\n/).map(s => s.trim()).filter(s => s.length > 0);
  }
}
