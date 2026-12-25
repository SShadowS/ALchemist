import * as assert from 'assert';
import * as vscode from 'vscode';
import { LatestRun } from '../../src/testing/latestRun';

/** A start function that logs its name and ends when the test says so. */
function job(log: string[], name: string) {
  let end!: () => void;
  let fail!: (e: Error) => void;
  let token: vscode.CancellationToken | undefined;
  return {
    start: (t: vscode.CancellationToken) => {
      token = t;
      log.push(name);
      return new Promise<void>((resolve, reject) => { end = resolve; fail = reject; });
    },
    end: () => end(),
    fail: (e: Error) => fail(e),
    cancelled: () => token?.isCancellationRequested,
  };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

suite('LatestRun', () => {
  let log: string[];
  let gate: LatestRun;
  setup(() => { log = []; gate = new LatestRun(); });

  test('one request runs at once and its promise ends with it', async () => {
    const a = job(log, 'a');
    const done = gate.request(a.start, true);
    assert.deepStrictEqual(log, ['a'], 'starts in the same turn');
    assert.strictEqual(a.cancelled(), false);
    a.end();
    await done;
  });

  test('a replaceable request cancels a replaceable run and starts only after it settled', async () => {
    const a = job(log, 'a');
    const b = job(log, 'b');
    const first = gate.request(a.start, true);
    const second = gate.request(b.start, true);
    assert.strictEqual(a.cancelled(), true, 'the running run is cancelled');
    await tick();
    assert.deepStrictEqual(log, ['a'], 'the new run waits for the old one to end');
    a.end();
    await first;
    await tick();
    assert.deepStrictEqual(log, ['a', 'b']);
    assert.strictEqual(b.cancelled(), false);
    b.end();
    await second;
  });

  test('of three replaceable requests while one runs only the last starts', async () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(n => job(log, n));
    const first = gate.request(a.start, true);
    const dropped1 = gate.request(b.start, true);
    const dropped2 = gate.request(c.start, true);
    const last = gate.request(d.start, true);
    await dropped1;
    await dropped2;
    assert.deepStrictEqual(log, ['a'], 'a replaced request ends without starting');
    a.end();
    await first;
    await tick();
    assert.deepStrictEqual(log, ['a', 'd']);
    d.end();
    await last;
    await tick();
    assert.deepStrictEqual(log, ['a', 'd'], 'the replaced ones never start');
  });

  test('a replaceable request does not cancel a run that is not replaceable, and starts after it', async () => {
    const explorer = job(log, 'explorer');
    const save = job(log, 'save');
    const first = gate.request(explorer.start, false);
    const second = gate.request(save.start, true);
    assert.strictEqual(explorer.cancelled(), false, 'a save never cancels a Test Explorer run');
    await tick();
    assert.deepStrictEqual(log, ['explorer']);
    explorer.end();
    await first;
    await tick();
    assert.deepStrictEqual(log, ['explorer', 'save']);
    save.end();
    await second;
  });

  test('two requests that are not replaceable both run, in order, and neither is cancelled', async () => {
    const a = job(log, 'a');
    const b = job(log, 'b');
    const first = gate.request(a.start, false);
    const second = gate.request(b.start, false);
    assert.strictEqual(a.cancelled(), false);
    await tick();
    assert.deepStrictEqual(log, ['a']);
    a.end();
    await first;
    await tick();
    assert.deepStrictEqual(log, ['a', 'b']);
    assert.strictEqual(b.cancelled(), false);
    b.end();
    await second;
  });

  test('a waiting request that is not replaceable survives later replaceable ones', async () => {
    const [a, explorer, save1, save2, save3] = ['a', 'explorer', 'save1', 'save2', 'save3'].map(n => job(log, n));
    const p = [gate.request(a.start, false), gate.request(explorer.start, false),
      gate.request(save1.start, true), gate.request(save2.start, true)];
    await p[2];
    a.end();
    await p[0];
    await tick();
    assert.deepStrictEqual(log, ['a', 'explorer'], 'the waiting Test Explorer run goes first');
    const late = gate.request(save3.start, true);
    await p[3];
    assert.strictEqual(explorer.cancelled(), false, 'and a save that arrives while it runs does not cancel it');
    explorer.end();
    await p[1];
    await tick();
    assert.deepStrictEqual(log, ['a', 'explorer', 'save3']);
    save3.end();
    await late;
  });

  test('a replaceable request of another kind neither cancels the running run nor drops a waiting one', async () => {
    const [runAll, save, scratch] = ['runAll', 'save', 'scratch'].map(n => job(log, n));
    const first = gate.request(runAll.start, true);
    const second = gate.request(scratch.start, true, 'scratch');
    assert.strictEqual(runAll.cancelled(), false, 'typing in a scratch file never cancels a test run');
    const third = gate.request(save.start, true);
    assert.strictEqual(runAll.cancelled(), true, 'a newer test run still does');
    runAll.end();
    await first;
    await tick();
    assert.deepStrictEqual(log, ['runAll', 'scratch'], 'the waiting scratch run was not dropped');
    assert.strictEqual(scratch.cancelled(), false);
    scratch.end();
    await second;
    await tick();
    assert.deepStrictEqual(log, ['runAll', 'scratch', 'save']);
    save.end();
    await third;
  });

  test('a start that rejects does not block the next request', async () => {
    const a = job(log, 'a');
    const b = job(log, 'b');
    const first = gate.request(a.start, false);
    const second = gate.request(b.start, false);
    a.fail(new Error('boom'));
    await assert.rejects(first, /boom/);
    await tick();
    assert.deepStrictEqual(log, ['a', 'b']);
    b.end();
    await second;
  });

  test('a start that throws does not block the next request', async () => {
    const b = job(log, 'b');
    await assert.rejects(gate.request(() => { throw new Error('sync boom'); }, true), /sync boom/);
    const second = gate.request(b.start, true);
    assert.deepStrictEqual(log, ['b']);
    b.end();
    await second;
  });

  test('a request after everything ended starts at once', async () => {
    const a = job(log, 'a');
    const b = job(log, 'b');
    const first = gate.request(a.start, true);
    a.end();
    await first;
    const second = gate.request(b.start, false);
    assert.deepStrictEqual(log, ['a', 'b']);
    assert.strictEqual(b.cancelled(), false);
    b.end();
    await second;
  });

  test('cancelCurrent with nothing running does nothing', async () => {
    gate.cancelCurrent();
    const a = job(log, 'a');
    const done = gate.request(a.start, true);
    assert.strictEqual(a.cancelled(), false);
    a.end();
    await done;
  });

  test('cancelCurrent cancels the running run, drops waiting replaceable requests and keeps the others', async () => {
    const [explorer, queued, save] = ['explorer', 'queued', 'save'].map(n => job(log, n));
    const first = gate.request(explorer.start, false);
    const second = gate.request(queued.start, false);
    const dropped = gate.request(save.start, true);
    gate.cancelCurrent();
    assert.strictEqual(explorer.cancelled(), true, 'Stop cancels a Test Explorer run too');
    await dropped;
    explorer.end();
    await first;
    await tick();
    assert.deepStrictEqual(log, ['explorer', 'queued']);
    assert.strictEqual(queued.cancelled(), false);
    queued.end();
    await second;
    await tick();
    assert.deepStrictEqual(log, ['explorer', 'queued'], 'the dropped save never starts');
  });
});
