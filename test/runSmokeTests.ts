import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { runTests } from '@vscode/test-electron';

/** The machine-local AL project of test/smoke/runtimeSmoke.smoke.ts. */
const ALPROJECT4 = String.raw`C:\Users\SShadowS\Documents\AL\ALProject4`;

/**
 * Smoke-test entry point. Runs the runtime smoke suite (full extension
 * activation against the user's local ALProject4 and the released AL Runner) in
 * its own VS Code process. Kept separate from `runIntegrationTests.ts` because:
 *
 *  - The smoke test activates the extension, which registers a global
 *    `vscode.tests.createTestController('alchemist', ...)`. The integration
 *    suite constructs its own controllers with the same id; running both
 *    sets in the same process triggers duplicate-id failures.
 *  - ALProject4 is opened as the workspace folder, so the workspace model has
 *    the app and the run can go through the test controller.
 *  - The smoke test depends on absolute paths to the user's machine; CI
 *    skips it via the existsSync guard inside the suite.
 */
async function main(): Promise<void> {
  // A profile folder is about 26 MB: all three temp folders go when the suites end.
  const temp: string[] = [];
  const tempDir = (prefix: string) => { temp.push(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); return temp[temp.length - 1]; };
  try {
    const extensionDevelopmentPath = path.resolve(__dirname, '../../');
    const extensionTestsPath = path.resolve(__dirname, './smoke/index');

    // Own profile folder, or VS Code restores a window of an earlier launch and the suite runs twice.
    const alProfile = tempDir('alch-smoke-profile-');
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      extensionTestsEnv: { ALCHEMIST_TEST_HOOKS: '1' },
      launchArgs: [...(fs.existsSync(ALPROJECT4) ? [ALPROJECT4, '--disable-workspace-trust'] : []), `--user-data-dir=${alProfile}`],
    });

    // The wiring suite: its own VS Code on a generated app, with a stub that gives .al files the language id `al`.
    // Its own profile folder: with the shared one VS Code restores the ALProject4 window and runs the suite there too.
    const workspace = tempDir('alch-wiring-');
    const profile = tempDir('alch-wiring-profile-');
    await runTests({
      extensionDevelopmentPath: [extensionDevelopmentPath, path.resolve(extensionDevelopmentPath, 'test/fixtures/al-language')],
      extensionTestsPath,
      extensionTestsEnv: { ALCHEMIST_TEST_HOOKS: '1', ALCHEMIST_SMOKE_FILES: '**/*.wiring.js', ALCHEMIST_WIRING_WS: workspace },
      launchArgs: [workspace, '--disable-workspace-trust', `--user-data-dir=${profile}`],
    });
  } catch (err) {
    console.error('Smoke tests failed:', err);
    process.exitCode = 1;
  } finally {
    for (const dir of temp) {
      // VS Code can hold a handle for a moment after it exits; what stays is left to the temp sweep.
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* left behind */ }
    }
  }
}

void main();
