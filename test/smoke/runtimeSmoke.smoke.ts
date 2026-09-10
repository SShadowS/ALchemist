import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import type { TestHooks } from '../../src/extension';
import type { ExecutionResult } from '../../src/runner/outputParser';
import { resolveReleasedRunner, pinRunnerViaEnv } from '../helpers/releasedRunner';

/**
 * End-to-end runtime smoke test.
 *
 * Drives the REAL extension through @vscode/test-electron against the user's
 * actual ALProject4 workspace + the RELEASED AL.Runner from PATH.
 *
 * Why we need this: every other test stops short of the full activation +
 * save-handler + engine-spawn + result-render path. The path-matcher bug fixed
 * earlier (findCoverageForFile dropping absolute fwd-slash paths) was invisible
 * to layer-tests because they used relative paths in fixtures. This test runs
 * the entire flow with the same wire-format the runtime sees, so the next
 * regression at any layer surfaces here.
 *
 * The AL project is a machine-local fixture, so a missing one skips. A missing
 * RUNNER does not skip — it fails, because this suite exists to exercise the
 * released runner end to end.
 */
const ALPROJECT4 = String.raw`C:\Users\SShadowS\Documents\AL\ALProject4`;
const CU1_PATH = path.join(ALPROJECT4, 'CU1.al');

suite('Runtime smoke — full extension activation against real ALProject4', function () {
  // First runtests call compiles AL → can take 10-15s; allow generous slack.
  this.timeout(60_000);

  const haveProject = fs.existsSync(CU1_PATH);
  if (!haveProject) {
    test.skip(`skipping runtime smoke: missing machine-local AL project at ${CU1_PATH}`, () => {});
    return;
  }

  test('runTests → full activation, engine spawn, and coverageV2 reach handleResult', async () => {
    const vscode = require('vscode');

    // 1. Point the engine at the RELEASED runner before activation, via the env
    //    var rather than a Global settings write — this suite used to persist a
    //    fork path into the user's settings.json and never restore it.
    const runner = resolveReleasedRunner();
    pinRunnerViaEnv(
      runner,
      vscode.workspace.getConfiguration('alchemist').get('alRunnerPath') as string | undefined,
    );

    // 2. Activate the extension and pull the test seam.
    const ext = vscode.extensions.getExtension('SShadowSdk.al-chemist');
    assert.ok(ext, 'ALchemist extension must be registered (check publisher.name in package.json)');
    const hooks = (await ext.activate()) as TestHooks | undefined;
    assert.ok(hooks, 'activate() must return TestHooks (set ALCHEMIST_TEST_HOOKS=1 in runIntegrationTests.ts)');

    // 3. Wait for the AL.Runner engine to spawn. With alRunnerPath pinned
    //    above this resolves promptly (no NuGet install).
    await hooks.awaitEngineReady();

    // 4. Open CU1.al so `vscode.window.activeTextEditor` is set inside
    //    handleResult — without it, applyResults is skipped and the
    //    DecorationManager never receives captures.
    const doc = await vscode.workspace.openTextDocument(CU1_PATH);
    await vscode.window.showTextDocument(doc);

    // 5. Drive the engine directly. This skips the runNow / routeSave / save
    //    paths (which need a workspace folder mount and would force us into a
    //    dual-extension-host launchArgs setup). What we're verifying is the
    //    seam from runtests-result → handleResult → applyResults — the path
    //    where every prior bug stage lived.
    const result = await hooks.runTestsAndApply([ALPROJECT4]);

    // 7. Inspect the runtime data — this is where every prior bug stage lived.
    assert.strictEqual(result.exitCode, 0, `runner exited with non-zero (${result.exitCode})`);
    assert.ok(result.tests.length > 0, 'tests array must be non-empty');
    assert.strictEqual(result.tests[0].status, 'passed', 'TestProc must pass');

    // 8. coverageV2 must include CU1.al with recorded hits. The released runner
    //    reports per-STATEMENT coverage; `lines` is not emitted (the retired fork
    //    did emit it, which is what the previous assertion here relied on).
    const coverageV2 = (result as ExecutionResult & {
      coverageV2?: { file: string; statements?: { hits: number }[] }[];
    }).coverageV2 ?? [];
    assert.ok(coverageV2.length > 0, 'coverageV2 must be present from --server protocol v2');
    const cu1Coverage = coverageV2.find(fc => fc.file.toLowerCase().endsWith('cu1.al'));
    assert.ok(cu1Coverage, 'coverageV2 must include CU1.al');
    assert.ok(
      (cu1Coverage.statements ?? []).some(s => s.hits > 0),
      'CU1.al must have at least one covered statement',
    );

    console.log(`[runtime smoke] ${coverageV2.length} coverage files — runtests path green`);
  });

  // Captures, iterations and the DecorationManager grouping assertions that used to
  // live in the test above now run against `execute` in
  // test/integration/upstreamRunnerE2E.itest.ts, because upstream AL.Runner supports
  // captureValues + iterationTracking on `execute` ONLY (docs/server-mode.md). Kept as a
  // visible pending test rather than deleted, so the gap shows up in every run.
  // Restore the assertions here once the runner reports them for runtests — see
  // docs/superpowers/specs/2026-09-10-runner-runtests-captures-iterations.md
  test.skip('runtests reports capturedValues + iterations (blocked: upstream execute-only)', () => {});
});
