import * as path from 'path';
import * as fs from 'fs';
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
  try {
    const extensionDevelopmentPath = path.resolve(__dirname, '../../');
    const extensionTestsPath = path.resolve(__dirname, './smoke/index');

    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      extensionTestsEnv: { ALCHEMIST_TEST_HOOKS: '1' },
      launchArgs: fs.existsSync(ALPROJECT4) ? [ALPROJECT4, '--disable-workspace-trust'] : [],
    });
  } catch (err) {
    console.error('Smoke tests failed:', err);
    process.exit(1);
  }
}

void main();
