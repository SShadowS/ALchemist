import * as cp from 'child_process';
import * as fs from 'fs';

/**
 * Absolute path to the RELEASED al-runner (the nuget global tool), for the
 * suites that execute real AL. These used to pin local fork builds, which meant
 * they validated a binary no user runs — and skipped silently once the fork
 * worktree was gone. Resolving from PATH keeps them honest, and a missing
 * runner is a loud failure, not a quiet skip.
 */
export function resolveReleasedRunner(): string {
  const pinned = process.env.ALCHEMIST_RUNNER_PATH;
  if (pinned && fs.existsSync(pinned)) return pinned;

  const probes = process.platform === 'win32'
    ? ['where al-runner', 'where.exe al-runner']
    : ['command -v al-runner', 'which al-runner'];

  for (const probe of probes) {
    let out = '';
    try {
      out = cp.execSync(probe, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      continue; // not on PATH via this probe
    }
    const hit = out.split(/\r?\n/)
      .map(s => s.trim())
      .find(s => s.length > 0 && fs.existsSync(s));
    if (hit) return hit;
  }

  throw new Error(
    'AL.Runner was not found on PATH. These suites execute real AL against the RELEASED runner.\n' +
    'Install it with:  dotnet tool install -g msdyn365bc.al.runner\n' +
    'Or set ALCHEMIST_RUNNER_PATH to a specific build.',
  );
}

/**
 * Pin the runner for the extension under test WITHOUT touching user settings.
 * `alchemist.alRunnerPath` outranks this env var, so a stale user-level setting
 * would silently swap the binary out from under the suite — hence the check.
 */
export function pinRunnerViaEnv(runnerPath: string, configuredSetting: string | undefined): void {
  if (configuredSetting && configuredSetting.trim() && configuredSetting !== runnerPath) {
    throw new Error(
      `alchemist.alRunnerPath is set to "${configuredSetting}", which overrides this suite's runner ` +
      `("${runnerPath}"). Clear that setting so the suite exercises the released runner.`,
    );
  }
  process.env.ALCHEMIST_RUNNER_PATH = runnerPath;
}
