import * as assert from 'assert';
import { stopRun, startRunner, runScratchGated } from '../../src/extension';
import { ExecutionEngine } from '../../src/execution/executionEngine';
import { LatestRun } from '../../src/testing/latestRun';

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

suite('runScratchGated', () => {
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const engine = {} as ExecutionEngine;

  /** A gate, a status bar that logs, and scratch runs that log and end when the test says so. */
  function harness(hasRunner = true) {
    const found = hasRunner ? engine : undefined;
    const calls: string[] = [];
    const ends: Array<() => void> = [];
    const deps = {
      gate: new LatestRun(),
      engine: async () => found,
      status: {
        setRunning: (mode: string) => { calls.push(`running ${mode}`); },
        clearRunning: () => { calls.push('clear'); },
      },
    };
    const scratch = (name: string) => runScratchGated(deps, 'scratch-standalone', () => {
      calls.push(`run ${name}`);
      return new Promise<void>(resolve => { ends.push(resolve); });
    });
    return { calls, ends, deps, scratch };
  }

  test('a scratch run sets the status bar running, runs, and clears it', async () => {
    const { calls, ends, scratch } = harness();
    const done = scratch('a');
    await tick();
    assert.deepStrictEqual(calls, ['running scratch-standalone', 'run a']);
    ends[0]();
    await done;
    assert.deepStrictEqual(calls, ['running scratch-standalone', 'run a', 'clear']);
  });

  test('during a test run it waits: the status bar is not touched until the test run ended', async () => {
    const { calls, ends, deps, scratch } = harness();
    let endTests!: () => void;
    const tests = deps.gate.request(() => new Promise<void>(resolve => { endTests = resolve; }), false);
    const done = scratch('a');
    await tick();
    assert.deepStrictEqual(calls, []);
    endTests();
    await tests;
    await tick();
    assert.deepStrictEqual(calls, ['running scratch-standalone', 'run a']);
    ends[0]();
    await done;
  });

  test('of two scratch saves that wait, only the latest runs', async () => {
    const { calls, ends, deps, scratch } = harness();
    let endTests!: () => void;
    const tests = deps.gate.request(() => new Promise<void>(resolve => { endTests = resolve; }), false);
    const first = scratch('a');
    const second = scratch('b');
    await first;
    endTests();
    await tests;
    await tick();
    assert.deepStrictEqual(calls, ['running scratch-standalone', 'run b']);
    ends[0]();
    await second;
  });

  test('a newer scratch run cancels the running one in the runner, and tells it so', async () => {
    const { calls, ends, deps } = harness();
    let cancels = 0;
    deps.engine = async () => ({ cancel: async () => { cancels++; } }) as unknown as ExecutionEngine;
    const cancelled: boolean[] = [];
    const scratch = (name: string) => runScratchGated(deps, 'scratch-standalone', (_eng, token) => {
      calls.push(`run ${name}`);
      return new Promise<void>(resolve => { ends.push(() => { cancelled.push(token.isCancellationRequested); resolve(); }); });
    });
    const first = scratch('a');
    await tick();
    const second = scratch('b');
    assert.strictEqual(cancels, 1);
    ends[0]();
    await first;
    await tick();
    ends[1]();
    await second;
    assert.deepStrictEqual(cancelled, [true, false]);
    assert.strictEqual(cancels, 1, 'a run that ended is not cancelled');
    assert.deepStrictEqual(calls.filter(c => c.startsWith('run ')), ['run a', 'run b']);
  });

  test('no runner: nothing runs and the status bar is not touched', async () => {
    const { calls, scratch } = harness(false);
    await scratch('a');
    assert.deepStrictEqual(calls, []);
  });

  test('a run that throws still clears the status bar and frees the gate', async () => {
    const { calls, deps } = harness();
    await assert.rejects(runScratchGated(deps, 'scratch-project', async () => { throw new Error('boom'); }), /boom/);
    assert.deepStrictEqual(calls, ['running scratch-project', 'clear']);
    let ran = false;
    await deps.gate.request(async () => { ran = true; }, true);
    assert.strictEqual(ran, true);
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
