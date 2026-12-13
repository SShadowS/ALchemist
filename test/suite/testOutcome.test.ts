import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { classifyTest, countsLine, failureFrame } from '../../src/runner/testOutcome';

const WIRE = path.resolve(__dirname, '../../../test/fixtures/v3-wire/runtests.ndjson');
const recorded = fs.readFileSync(WIRE, 'utf8').split('\n').filter(l => l).map(l => JSON.parse(l));

suite('classifyTest (AL Runner v3 test lines)', () => {
  test('recorded lines: two passes and two failures', () => {
    const states = recorded.filter(l => l.type === 'test').map(l => `${l.method}:${classifyTest(l).state}`);
    assert.deepStrictEqual(states, [
      'RunsLoop:passed', 'Fails:failed', 'Messages:passed', 'UnhandledMessage:failed',
    ]);
  });

  test('a refused test is not run, not an error', () => {
    const o = classifyTest({ status: 'error', notRun: true, message: 'NotRun: out-of-scope: Foo is not supported' });
    assert.strictEqual(o.state, 'notRun');
    assert.strictEqual(o.reason, 'NotRun: out-of-scope: Foo is not supported');
  });

  test('a timed-out test is notRun on the wire but an error for the user', () => {
    const o = classifyTest({ status: 'error', notRun: true, clock: 'cpu', message: 'Test exceeded 20s timeout.' });
    assert.strictEqual(o.state, 'timedOut');
  });

  test('a test the runner codeunit skipped is skipped', () => {
    const o = classifyTest({ status: 'skipped', skipped: true, message: 'OnBeforeTestRun answered false' });
    assert.strictEqual(o.state, 'skipped');
    assert.strictEqual(o.reason, 'OnBeforeTestRun answered false');
  });

  test('a flagged pass is still a pass, with the flag kept', () => {
    assert.deepStrictEqual(classifyTest({ status: 'pass', flagged: true }), { state: 'passed', flagged: true, reason: undefined });
    assert.strictEqual(classifyTest({ status: 'pass' }).flagged, false);
  });

  test('error without notRun is an error', () => {
    assert.strictEqual(classifyTest({ status: 'error', message: 'x' }).state, 'errored');
  });

  test('an unknown status is an error, never a pass', () => {
    assert.strictEqual(classifyTest({ status: 'weird' }).state, 'errored');
  });

  test('a test a cancel stopped (AL Runner #10247) is not run, with the reason', () => {
    const line = {
      codeunit: 50900, codeunitName: 'Cancel Probe Tests', durationMs: 371, message: 'NotRun: out-of-scope: cancelled',
      method: 'A_Slow', name: 'Codeunit50900.A_Slow', notRun: true, raisedIn: [], status: 'error', type: 'test',
    };
    assert.deepStrictEqual(classifyTest(line), { state: 'notRun', flagged: false, reason: 'NotRun: out-of-scope: cancelled' });
  });
});

suite('failureFrame', () => {
  const lib = { name: 'Lib.Boom', file: 'C:/a/Lib.al', line: 5, column: 9 };
  const test_ = { name: 'T.Fails', file: 'C:/a/Tests.al', line: 25, column: 9 };

  test('the first frame with a file and a line', () => {
    assert.strictEqual(failureFrame([lib, test_]), lib);
  });

  test('a frame with no file is skipped', () => {
    assert.strictEqual(failureFrame([{ name: 'Sys.X', line: 3 }, test_]), test_);
  });

  test('a frame inside a package is skipped: it cannot be opened', () => {
    assert.strictEqual(failureFrame([{ name: 'Base.X', file: 'C:/p/Base.app!/src/X.al', line: 3 }, test_]), test_);
  });

  test('undefined for no frames or none with a position', () => {
    assert.strictEqual(failureFrame(undefined), undefined);
    assert.strictEqual(failureFrame([{ name: 'Sys.X' }]), undefined);
  });
});

suite('countsLine', () => {
  test('recorded summary', () => {
    const summary = recorded.find(l => l.type === 'summary');
    assert.strictEqual(countsLine(summary), '2 passed, 2 failed');
  });

  test('names not run, skipped and flagged only when present', () => {
    assert.strictEqual(
      countsLine({ passed: 5, failed: 0, notRun: 2, skipped: 1, flagged: 3 }),
      '5 passed (3 flagged), 0 failed, 2 not run, 1 skipped');
  });
});
