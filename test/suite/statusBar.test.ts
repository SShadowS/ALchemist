import * as assert from 'assert';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { StatusBarManager, statusText, COMPILE_TEXT_AFTER_MS } from '../../src/output/statusBar';
import { ExecutionResult } from '../../src/runner/outputParser';
import { TestEvent } from '../../src/execution/protocolV2Types';

/** The mock item behind the manager. */
function itemOf(sb: StatusBarManager): { text: string; tooltip: string | undefined; command: string | undefined; backgroundColor: { id: string } | undefined } {
  return (sb as any).item;
}

function makeResult(overrides: Partial<ExecutionResult> = {}): ExecutionResult {
  return {
    mode: 'test', tests: [], messages: [], stderrOutput: [],
    summary: { passed: 0, failed: 0, errors: 0, total: 0 },
    coverage: [], exitCode: 0, durationMs: 42, capturedValues: [], cached: false, iterations: [],
    ...overrides,
  };
}

const line = (method: string, over: Partial<TestEvent> = {}): TestEvent =>
  ({ type: 'test', codeunit: 50100, method, name: `Codeunit50100.${method}`, status: 'pass', ...over });

/** A test result with `passed` passing lines and the given other lines. */
function testResult(passed: number, others: TestEvent[] = [], over: Partial<ExecutionResult> = {}): ExecutionResult {
  const testEvents = [...Array.from({ length: passed }, (_, i) => line(`P${i}`)), ...others];
  return makeResult({
    testEvents,
    summary: { passed, failed: others.filter(e => e.status === 'fail').length, errors: 0, total: testEvents.length },
    ...over,
  });
}

const COMPILING = '$(sync~spin) Compiling, a first run can take a minute $(debug-stop)';
const run = (over: Partial<{ done: number; compiling: boolean; stopping: boolean }> = {}) =>
  ({ done: 0, compiling: false, stopping: false, ...over });

suite('statusText: every row of the spec table', () => {
  test('no runner', () => {
    assert.strictEqual(statusText({ runnerMissing: 'not found' }), '$(warning) AL Runner missing');
  });

  test('idle, no results', () => {
    assert.strictEqual(statusText({}), '$(beaker) ALchemist');
  });

  test('running, before the first test line', () => {
    assert.strictEqual(statusText({ run: run() }), '$(sync~spin) Running $(debug-stop)');
  });

  test('running, after test lines', () => {
    assert.strictEqual(statusText({ run: run({ done: 12 }) }), '$(sync~spin) 12 done $(debug-stop)');
  });

  test('running, 3 s with no test line', () => {
    assert.strictEqual(statusText({ run: run({ compiling: true }) }), COMPILING);
  });

  test('compiling beats the count: the next app of a run compiles', () => {
    assert.strictEqual(statusText({ run: run({ compiling: true, done: 1 }) }), COMPILING);
  });

  test('stopping', () => {
    assert.strictEqual(statusText({ run: run({ done: 4, stopping: true }) }), '$(sync~spin) Stopping after the current test');
  });

  test('test result, all passed', () => {
    assert.strictEqual(statusText({ result: { kind: 'tests', passed: 41, total: 41, failed: 0 } }), '$(check) 41/41');
  });

  test('test result with a failure', () => {
    assert.strictEqual(statusText({ result: { kind: 'tests', passed: 40, total: 42, failed: 2 } }), '$(error) 40/42');
  });

  test('test result with only tests that were not run has no error icon', () => {
    assert.strictEqual(statusText({ result: { kind: 'tests', passed: 40, total: 42, failed: 0 } }), '$(check) 40/42');
  });

  test('test result with a focused test', () => {
    assert.strictEqual(
      statusText({ result: { kind: 'tests', passed: 41, total: 41, failed: 0 }, focus: 'TestPostInvoice' }),
      '$(check) 41/41 $(eye) TestPostInvoice',
    );
  });

  test('run failed', () => {
    assert.strictEqual(statusText({ result: { kind: 'runFailed', error: 'boom' }, focus: 'T' }), '$(error) Run failed');
  });

  test('scratch result', () => {
    assert.strictEqual(statusText({ result: { kind: 'scratch', ok: true, durationMs: 120 } }), '$(check) Scratch 120 ms');
    assert.strictEqual(statusText({ result: { kind: 'scratch', ok: false, durationMs: 120 }, focus: 'T' }), '$(warning) Scratch failed');
    assert.strictEqual(
      statusText({ result: { kind: 'scratch', ok: false, durationMs: 120, typing: true } }),
      '$(edit) Scratch does not compile yet',
    );
  });

  test('a run shows over the last result, and no runner over everything', () => {
    const result = { kind: 'tests' as const, passed: 1, total: 1, failed: 0 };
    assert.strictEqual(statusText({ run: run(), result }), '$(sync~spin) Running $(debug-stop)');
    assert.strictEqual(statusText({ runnerMissing: 'gone', run: run(), result }), '$(warning) AL Runner missing');
  });
});

suite('StatusBarManager', () => {
  let sb: StatusBarManager;
  let clock: sinon.SinonFakeTimers;
  const text = () => itemOf(sb).text;
  const isRed = () => itemOf(sb).backgroundColor?.id === 'statusBarItem.errorBackground';

  setup(() => {
    clock = sinon.useFakeTimers();
    sb = new StatusBarManager();
  });
  teardown(() => {
    sb.dispose();
    clock.restore();
  });

  test('exactly one status bar item is created, and a click opens the menu', () => {
    const original = vscode.window.createStatusBarItem;
    let created = 0;
    (vscode.window as any).createStatusBarItem = (...args: any[]) => {
      created++;
      return (original as any)(...args);
    };
    try {
      const one = new StatusBarManager();
      one.setRunning('test');
      one.setProgress(1);
      one.setResult(testResult(1));
      one.setFocus('T');
      one.clearRunning();
      assert.strictEqual(created, 1);
      assert.strictEqual(itemOf(one).command, 'alchemist.showMenu');
      one.dispose();
    } finally {
      (vscode.window as any).createStatusBarItem = original;
    }
  });

  test('text is the text of the item', () => {
    assert.strictEqual(sb.text, itemOf(sb).text);
    sb.setRunning('test');
    assert.strictEqual(sb.text, itemOf(sb).text);
    assert.notStrictEqual(sb.text, '$(beaker) ALchemist');
  });

  test('starts idle', () => {
    assert.strictEqual(text(), '$(beaker) ALchemist');
    assert.strictEqual(itemOf(sb).tooltip, 'ALchemist: ready');
  });

  test('Running, then N done after each progress call', () => {
    sb.setRunning('test');
    assert.strictEqual(text(), '$(sync~spin) Running $(debug-stop)');
    sb.setProgress(1);
    assert.strictEqual(text(), '$(sync~spin) 1 done $(debug-stop)');
    sb.setProgress(2);
    assert.strictEqual(text(), '$(sync~spin) 2 done $(debug-stop)');
  });

  test('the compile text appears after 3 s with no test line', () => {
    sb.setRunning('test');
    clock.tick(COMPILE_TEXT_AFTER_MS - 1);
    assert.strictEqual(text(), '$(sync~spin) Running $(debug-stop)');
    clock.tick(1);
    assert.strictEqual(text(), COMPILING);
    sb.setProgress(1);
    assert.strictEqual(text(), '$(sync~spin) 1 done $(debug-stop)');
  });

  test('the compile text never appears after a test line arrived', () => {
    sb.setRunning('test');
    sb.setProgress(1);
    clock.tick(COMPILE_TEXT_AFTER_MS * 2);
    assert.strictEqual(text(), '$(sync~spin) 1 done $(debug-stop)');
  });

  test('the compile text never appears after the run ended', () => {
    sb.setRunning('test');
    sb.clearRunning();
    clock.tick(COMPILE_TEXT_AFTER_MS * 2);
    assert.strictEqual(text(), '$(beaker) ALchemist');
  });

  test('a second run restarts the 3 s', () => {
    sb.setRunning('test');
    clock.tick(COMPILE_TEXT_AFTER_MS - 1);
    sb.clearRunning();
    sb.setRunning('test');
    clock.tick(COMPILE_TEXT_AFTER_MS - 1);
    assert.strictEqual(text(), '$(sync~spin) Running $(debug-stop)');
    clock.tick(1);
    assert.strictEqual(text(), COMPILING);
  });

  test('the compile text does not replace Stopping', () => {
    sb.setRunning('test');
    sb.setStopping();
    clock.tick(COMPILE_TEXT_AFTER_MS * 2);
    assert.strictEqual(text(), '$(sync~spin) Stopping after the current test');
  });

  test('a compile phase shows the compile text at once, the tests phase Running', () => {
    sb.setRunning('test');
    sb.setPhase('compile');
    assert.strictEqual(text(), COMPILING);
    sb.setPhase('tests');
    assert.strictEqual(text(), '$(sync~spin) Running $(debug-stop)');
    clock.tick(COMPILE_TEXT_AFTER_MS * 2);
    assert.strictEqual(text(), '$(sync~spin) Running $(debug-stop)', 'with phases the 3 s guess never fires');
  });

  test('a second app that compiles says Compiling, its first test line the count', () => {
    sb.setRunning('test');
    sb.setProgress(3);
    sb.setPhase('compile');
    assert.strictEqual(text(), COMPILING);
    sb.setProgress(4);
    assert.strictEqual(text(), '$(sync~spin) 4 done $(debug-stop)');
  });

  test('a phase with no run does nothing', () => {
    sb.setPhase('compile');
    assert.strictEqual(text(), '$(beaker) ALchemist');
  });

  test('a scratch run shows Running and the compile text too', () => {
    sb.setRunning('scratch-standalone');
    assert.strictEqual(text(), '$(sync~spin) Running $(debug-stop)');
    clock.tick(COMPILE_TEXT_AFTER_MS);
    assert.strictEqual(text(), COMPILING);
  });

  test('setStopping says the run stops after the current test, only while a run is on', () => {
    sb.setStopping();
    assert.strictEqual(text(), '$(beaker) ALchemist', 'nothing runs: nothing to stop');
    sb.setRunning('test');
    sb.setStopping();
    assert.strictEqual(text(), '$(sync~spin) Stopping after the current test');
    sb.setProgress(3);
    assert.strictEqual(text(), '$(sync~spin) Stopping after the current test', 'a late test line does not undo it');
    sb.clearRunning();
    sb.setStopping();
    assert.strictEqual(text(), '$(beaker) ALchemist', 'the run is over');
  });

  test('a result shows when the run ends, not before: a multi-app run can still be stopped', () => {
    sb.setRunning('test');
    sb.setProgress(3);
    sb.setResult(testResult(3));
    assert.strictEqual(text(), '$(sync~spin) 3 done $(debug-stop)');
    sb.setStopping();
    assert.strictEqual(text(), '$(sync~spin) Stopping after the current test');
    sb.clearRunning();
    assert.strictEqual(text(), '$(check) 3/3');
  });

  test('the totals of a two-app run are summed', () => {
    sb.setRunning('test');
    sb.setResult(testResult(3));
    sb.setResult(testResult(1, [line('F', { status: 'fail' })]));
    sb.clearRunning();
    assert.strictEqual(text(), '$(error) 4/5');
    assert.ok(isRed());
  });

  test('the next run starts its totals at zero', () => {
    sb.setRunning('test');
    sb.setResult(testResult(3));
    sb.clearRunning();
    sb.setRunning('test');
    sb.setResult(testResult(2));
    sb.clearRunning();
    assert.strictEqual(text(), '$(check) 2/2');
    assert.ok(!isRed());
  });

  test('a run with only skipped and not-run tests has no error background', () => {
    sb.setRunning('test');
    sb.setResult(testResult(1, [
      line('S', { status: 'skipped' }),
      line('N', { status: 'error', notRun: true }),
      line('T', { status: 'error', notRun: true, clock: 'wall' }),
    ], { summary: { passed: 1, failed: 0, errors: 2, total: 4, notRun: 2, skipped: 1 } }));
    sb.clearRunning();
    assert.strictEqual(text(), '$(check) 1/4');
    assert.ok(!isRed());
  });

  test('an errored test is a failure', () => {
    sb.setRunning('test');
    sb.setResult(testResult(1, [line('E', { status: 'error' })]));
    sb.clearRunning();
    assert.strictEqual(text(), '$(error) 1/2');
    assert.ok(isRed());
  });

  test('a result with no test lines counts from its summary', () => {
    sb.setRunning('test');
    sb.setResult(makeResult({ summary: { passed: 2, failed: 1, errors: 0, total: 3 } }));
    sb.clearRunning();
    assert.strictEqual(text(), '$(error) 2/3');
  });

  test('a run failure shows Run failed, red, with the first error line as tooltip', () => {
    sb.setRunning('test');
    sb.setResult(makeResult({ summary: undefined, exitCode: 1, stderrOutput: ['Foo.al(3,1): error AL0118\nsecond line', 'more'] }));
    sb.clearRunning();
    assert.strictEqual(text(), '$(error) Run failed');
    assert.strictEqual(itemOf(sb).tooltip, 'Foo.al(3,1): error AL0118');
    assert.ok(isRed());
  });

  test('a run failure with no error text still has a tooltip', () => {
    sb.setRunning('test');
    sb.setResult(makeResult({ summary: undefined, exitCode: 1 }));
    sb.clearRunning();
    assert.strictEqual(text(), '$(error) Run failed');
    assert.ok(itemOf(sb).tooltip);
  });

  test('one failed app makes the whole run failed', () => {
    sb.setRunning('test');
    sb.setResult(testResult(3));
    sb.setResult(makeResult({ summary: undefined, exitCode: 1, stderrOutput: ['compile error'] }));
    sb.clearRunning();
    assert.strictEqual(text(), '$(error) Run failed');
  });

  test('a non-zero exit code with tests is a test result, not a run failure', () => {
    sb.setRunning('test');
    sb.setResult(testResult(1, [line('F', { status: 'fail' })], { exitCode: 1 }));
    sb.clearRunning();
    assert.strictEqual(text(), '$(error) 1/2');
  });

  test('a run that left no result keeps the last one', () => {
    sb.setRunning('test');
    sb.setResult(testResult(2));
    sb.clearRunning();
    sb.setRunning('test');
    sb.clearRunning();
    assert.strictEqual(text(), '$(check) 2/2');
  });

  test('the focus segment is added, replaced and removed, and survives a new result', () => {
    sb.setRunning('test');
    sb.setResult(testResult(2));
    sb.clearRunning();
    sb.setFocus('TestA');
    assert.strictEqual(text(), '$(check) 2/2 $(eye) TestA');
    sb.setFocus('TestB');
    assert.strictEqual(text(), '$(check) 2/2 $(eye) TestB');
    sb.setRunning('test');
    sb.setResult(testResult(3));
    sb.clearRunning();
    assert.strictEqual(text(), '$(check) 3/3 $(eye) TestB');
    sb.setFocus(undefined);
    assert.strictEqual(text(), '$(check) 3/3');
  });

  test('a focus with no test result is not shown', () => {
    sb.setFocus('TestA');
    assert.strictEqual(text(), '$(beaker) ALchemist');
  });

  test('scratch results', () => {
    sb.setRunning('scratch-standalone');
    sb.setResult(makeResult({ mode: 'scratch', durationMs: 120 }));
    sb.clearRunning();
    assert.strictEqual(text(), '$(check) Scratch 120 ms');
    assert.ok(!isRed());
    sb.setRunning('scratch-standalone');
    sb.setResult(makeResult({ mode: 'scratch', exitCode: 1 }));
    sb.clearRunning();
    assert.strictEqual(text(), '$(warning) Scratch failed');
    assert.ok(!isRed());
  });

  test('a typed scratch run that does not compile is not a failure; a saved one is', () => {
    sb.setResult(makeResult({ mode: 'scratch', exitCode: 3 }), true);
    assert.strictEqual(text(), '$(edit) Scratch does not compile yet');
    assert.strictEqual(itemOf(sb).tooltip, 'ALchemist: the scratch file does not compile yet');
    assert.ok(!isRed());
    sb.setResult(makeResult({ mode: 'scratch', exitCode: 3 }));
    assert.strictEqual(text(), '$(warning) Scratch failed');
  });

  test('a typed scratch run that compiles shows as any scratch run: failed at run time, or its duration', () => {
    sb.setResult(makeResult({ mode: 'scratch', exitCode: 1 }), true);
    assert.strictEqual(text(), '$(warning) Scratch failed');
    sb.setResult(makeResult({ mode: 'scratch', durationMs: 7 }), true);
    assert.strictEqual(text(), '$(check) Scratch 7 ms');
  });

  test('a runner note is the last line of every tooltip, except while the runner is missing', () => {
    sb.setRunnerNote('AL Runner 3.0.0-alpha.17 is newer than the tested one.');
    assert.strictEqual(itemOf(sb).tooltip, 'ALchemist: ready\nAL Runner 3.0.0-alpha.17 is newer than the tested one.');
    sb.setResult(testResult(1));
    assert.strictEqual(itemOf(sb).tooltip, 'ALchemist: 1 of 1 passed, 0 failed\nAL Runner 3.0.0-alpha.17 is newer than the tested one.');
    sb.setRunnerMissing('gone');
    assert.strictEqual(itemOf(sb).tooltip, 'gone');
    sb.setRunnerMissing(undefined);
    sb.setRunnerNote(undefined);
    assert.strictEqual(itemOf(sb).tooltip, 'ALchemist: 1 of 1 passed, 0 failed');
  });

  test('clearResult goes back to idle and drops the focus', () => {
    sb.setResult(testResult(2));
    sb.setFocus('TestA');
    sb.clearResult();
    assert.strictEqual(text(), '$(beaker) ALchemist');
    sb.setRunning('test');
    sb.setResult(testResult(1));
    sb.clearRunning();
    assert.strictEqual(text(), '$(check) 1/1', 'no focus segment: it was dropped');
  });

  test('runner missing shows the reason as tooltip and stays until the runner is found', () => {
    sb.setRunnerMissing('No AL Runner 3 was found on PATH.');
    assert.strictEqual(text(), '$(warning) AL Runner missing');
    assert.strictEqual(itemOf(sb).tooltip, 'No AL Runner 3 was found on PATH.');
    sb.clearRunning();
    sb.clearResult();
    sb.setFocus('T');
    assert.strictEqual(text(), '$(warning) AL Runner missing');
    sb.setRunnerMissing(undefined);
    assert.strictEqual(text(), '$(beaker) ALchemist');
  });

  test('no tooltip names a protocol', () => {
    const check = (when: string) => {
      const { tooltip } = itemOf(sb);
      assert.ok(tooltip, `tooltip must be set ${when}`);
      assert.ok(!/protocol/i.test(tooltip), `no protocol text ${when}; got: ${tooltip}`);
    };
    check('when idle');
    sb.setRunning('test');
    check('when running tests');
    sb.setStopping();
    check('when stopping');
    sb.setResult(testResult(1));
    sb.clearRunning();
    check('after a test result');
    sb.setResult(makeResult({ mode: 'scratch' }));
    check('after a scratch result');
  });
});
