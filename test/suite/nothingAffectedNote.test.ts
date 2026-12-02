import * as assert from 'assert';
import { nothingAffectedNote } from '../../src/extension';
import { ExecutionResult, RunSummary } from '../../src/runner/outputParser';

const resultWith = (summary: RunSummary | undefined): ExecutionResult => ({
  mode: 'test', tests: [], messages: [], stderrOutput: [], summary, coverage: [],
  exitCode: 0, durationMs: 1, capturedValues: [], cached: true, iterations: [],
});
const counts = { passed: 0, failed: 0, errors: 0, total: 0 };

suite('nothingAffectedNote', () => {
  test('an affected run where nothing ran says how many tests were left alone', () => {
    const note = nothingAffectedNote(resultWith({ ...counts, affected: { ran: 0, skipped: 4, skippedFailing: 0 } }));
    assert.strictEqual(note, 'No test is affected by this change: 4 not run again.');
  });

  test('it names the tests that still fail from an earlier run', () => {
    const note = nothingAffectedNote(resultWith({ ...counts, affected: { ran: 0, skipped: 4, skippedFailing: 2 } }));
    assert.ok(note!.endsWith('4 not run again, 2 still failing from an earlier run.'), note);
  });

  test('an affected run that ran tests has no note', () => {
    assert.strictEqual(nothingAffectedNote(resultWith({ ...counts, affected: { ran: 3, skipped: 1, skippedFailing: 0 } })), undefined);
  });

  test('a plain run, a failed request and a scratch run have no note', () => {
    assert.strictEqual(nothingAffectedNote(resultWith(counts)), undefined);
    assert.strictEqual(nothingAffectedNote(resultWith(undefined)), undefined);
    assert.strictEqual(nothingAffectedNote({ ...resultWith(undefined), mode: 'scratch' }), undefined);
  });
});
