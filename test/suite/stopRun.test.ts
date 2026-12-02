import * as assert from 'assert';
import { stopRun, startRunner } from '../../src/extension';
import { ExecutionEngine } from '../../src/execution/executionEngine';

/** Records, in order, what stopRun did with its dependencies. */
function harness(stopped: boolean | undefined) {
  const calls: string[] = [];
  const engine = stopped === undefined ? undefined : {
    stop: async (graceMs: number) => { calls.push(`stop ${graceMs}`); return stopped; },
    dispose: async () => { calls.push('dispose'); },
  } as unknown as ExecutionEngine;
  return {
    calls,
    deps: {
      gate: { cancelCurrent: () => { calls.push('cancelCurrent'); } },
      engine,
      graceMs: 5000,
      restart: () => { calls.push('restart'); },
      notify: (message: string) => { calls.push(`notify ${message}`); },
      status: { setStopping: () => { calls.push('setStopping'); } },
    },
  };
}

suite('stopRun', () => {
  test('a run that ends in time: no message and no restart', async () => {
    const { calls, deps } = harness(true);
    await stopRun(deps);
    assert.deepStrictEqual(calls, ['cancelCurrent', 'setStopping', 'stop 5000']);
  });

  test('a run that does not end: the runner is disposed and restarted, and the message says what it costs', async () => {
    const { calls, deps } = harness(false);
    await stopRun(deps);
    assert.deepStrictEqual(calls, [
      'cancelCurrent', 'setStopping', 'stop 5000', 'dispose', 'restart',
      'notify The test did not stop. AL Runner was restarted, so the next run compiles again (about a minute).',
    ]);
  });

  test('no engine: nothing happens', async () => {
    const { calls, deps } = harness(undefined);
    await stopRun(deps);
    assert.deepStrictEqual(calls, []);
  });
});

suite('startRunner', () => {
  /** Records what startRunner did; `found` is the runner path, or the error the lookup throws. */
  function host(found: string | Error) {
    const calls: string[] = [];
    return {
      calls,
      host: {
        locate: async () => {
          calls.push('locate');
          if (found instanceof Error) { throw found; }
          return found;
        },
        setEngine: (runnerPath: string | undefined) => { calls.push(`engine ${runnerPath}`); },
        status: { setRunnerMissing: (reason: string | undefined) => { calls.push(`missing ${reason}`); } },
        notify: (reason: string) => { calls.push(`notify ${reason}`); },
      },
    };
  }

  test('a runner that is found: the old engine is dropped, a new one is built and the status bar is cleared', async () => {
    const { calls, host: h } = host('C:/tools/al-runner.exe');
    assert.strictEqual(await startRunner(h), undefined);
    assert.deepStrictEqual(calls, ['engine undefined', 'locate', 'engine C:/tools/al-runner.exe', 'missing undefined']);
  });

  test('no runner: no engine, the reason in the status bar and one message', async () => {
    const { calls, host: h } = host(new Error('al-runner was not found on PATH.'));
    assert.strictEqual(await startRunner(h), 'al-runner was not found on PATH.');
    assert.deepStrictEqual(calls, [
      'engine undefined', 'locate',
      'missing al-runner was not found on PATH.', 'notify al-runner was not found on PATH.',
    ]);
  });

  test('found on a second try: the missing state ends', async () => {
    const missing = host(new Error('gone'));
    await startRunner(missing.host);
    const found = host('al-runner');
    await startRunner(found.host);
    assert.strictEqual(found.calls.pop(), 'missing undefined');
  });
});
