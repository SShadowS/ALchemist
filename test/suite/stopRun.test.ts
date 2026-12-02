import * as assert from 'assert';
import { stopRun } from '../../src/extension';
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
