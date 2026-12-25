import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { DecorationManager, formatCaptureGroup } from '../../src/editor/decorations';
import {
  WS, FILE, DecorationCall, fakeEditor, callsFor, lastRanges, lastTexts, capture, coverageOf, makeBucket, scratchResult,
} from '../helpers/decorationFakes';

const A = 'test-11111111-1111-1111-1111-111111111111-50100-Setup';
const B = 'test-11111111-1111-1111-1111-111111111111-50200-Setup';

/** Statement 0 of scope S on the given 1-based line of Foo.al. */
const stmtOn = (line: number, hits = 1) => coverageOf([{ id: 0, scope: 'S', line, column: 5, hits }]);

suite('DecorationManager: one bucket per test item id', () => {
  let dm: DecorationManager;
  let calls: DecorationCall[];
  const captured = () => (dm as any).capturedValueDecorationType;

  setup(() => {
    dm = new DecorationManager(__dirname);
    calls = [];
  });
  teardown(() => dm.dispose());

  /** Two codeunits with a test of the same name; both reach Foo.al, through different statement tables. */
  function setAB(): void {
    dm.setTestValues(makeBucket({ id: A, label: 'Setup', captures: [capture('x', '1', 0)] }, stmtOn(3)));
    dm.setTestValues(makeBucket({ id: B, label: 'Setup', captures: [capture('x', '2', 0)] }, stmtOn(9)));
  }

  test('two codeunits with a same-named test keep separate buckets', () => {
    setAB();
    assert.deepStrictEqual(dm.getBuckets().map(b => b.id), [A, B]);
    assert.deepStrictEqual(dm.getBuckets().map(b => b.captures[0].value), ['1', '2']);
  });

  test('with A focused, paint shows only A values in a file both reach', () => {
    setAB();
    dm.setFocusedTest(A);
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastTexts(calls, captured()), ['  x = 1']);
  });

  test('switching to B shows only B values', () => {
    setAB();
    dm.setFocusedTest(A);
    dm.paint(fakeEditor(FILE, calls));
    dm.setFocusedTest(B);
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastTexts(calls, captured()), ['  x = 2']);
  });

  test('with no focused test no value is painted: never the union', () => {
    setAB();
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastRanges(calls, captured()), []);
  });

  test('a focused id with no bucket paints no value', () => {
    setAB();
    dm.setFocusedTest('test-none');
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastRanges(calls, captured()), []);
  });

  test('a capture is placed with the model of its own bucket, whatever another result has at that id', () => {
    setAB();
    dm.setFocusedTest(A);
    dm.paint(fakeEditor(FILE, calls));
    // A's table has statement 0 on line 3; B's has it on line 9.
    assert.strictEqual(lastRanges(calls, captured())[0].range.start.line, 2);
    dm.setFocusedTest(B);
    dm.paint(fakeEditor(FILE, calls));
    assert.strictEqual(lastRanges(calls, captured())[0].range.start.line, 8);
  });

  test('the Message() calls of the focused test are painted on the line of their statement', () => {
    const messages = [{ text: 'hi', scopeName: 'S', statementId: 0 }];
    dm.setTestValues(makeBucket({ id: A, messages }, stmtOn(3)));
    dm.setTestValues(makeBucket({ id: B, messages: [{ text: 'other', scopeName: 'S', statementId: 0 }] }, stmtOn(9)));
    dm.setFocusedTest(A);
    dm.paint(fakeEditor(FILE, calls));
    const type = (dm as any).messageDecorationType;
    assert.deepStrictEqual(lastTexts(calls, type), ['  → hi']);
    assert.strictEqual(lastRanges(calls, type)[0].range.start.line, 2);
  });

  test('with no focused test no message is painted', () => {
    dm.setTestValues(makeBucket({ id: A, messages: [{ text: 'hi', scopeName: 'S', statementId: 0 }] }, stmtOn(3)));
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastRanges(calls, (dm as any).messageDecorationType), []);
  });

  test('a capture in another file is not painted here', () => {
    dm.setTestValues(makeBucket({ id: A, captures: [capture('x', '1', 0, 'S', path.join(WS, 'src', 'Other.al'))] }, stmtOn(3)));
    dm.setFocusedTest(A);
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastRanges(calls, captured()), []);
  });

  test('setFocusedTest says whether the focus changed', () => {
    assert.strictEqual(dm.getFocusedTest(), undefined);
    assert.strictEqual(dm.setFocusedTest(undefined), false);
    assert.strictEqual(dm.setFocusedTest(A), true);
    assert.strictEqual(dm.setFocusedTest(A), false);
    assert.strictEqual(dm.getFocusedTest(), A);
    assert.strictEqual(dm.setFocusedTest(B), true);
    assert.strictEqual(dm.setFocusedTest(undefined), true);
  });

  test('buckets survive a run that only ran B again, and B is replaced', () => {
    setAB();
    dm.setTestValues(makeBucket({ id: B, label: 'Setup', captures: [capture('x', '22', 0)] }, stmtOn(9)));
    const byId = new Map(dm.getBuckets().map(b => [b.id, b]));
    assert.strictEqual(byId.size, 2);
    assert.strictEqual(byId.get(A)!.captures[0].value, '1');
    assert.strictEqual(byId.get(B)!.captures[0].value, '22');
  });

  test('clearAll empties buckets, the scratch result and the focus', () => {
    const scratchFile = path.join(WS, 'scratch1', 'scratch1.al');
    setAB();
    dm.setFocusedTest(A);
    dm.setScratchResult(scratchResult({
      capturedValues: [capture('s', '5', 0, 'S', 'scratch1.al')],
      coverageV2: coverageOf([{ id: 0, scope: 'S', line: 2, column: 1, hits: 1 }], 'scratch1.al'),
    }), scratchFile, path.dirname(scratchFile));

    dm.clearAll();

    assert.deepStrictEqual(dm.getBuckets(), []);
    assert.strictEqual(dm.getFocusedTest(), undefined);
    dm.paint(fakeEditor(scratchFile, calls));
    dm.paint(fakeEditor(FILE, calls));
    assert.ok(calls.every(c => c.ranges.length === 0), 'nothing is painted after Clear Results');
  });

  test('clearAll clears every visible editor', () => {
    const editor = fakeEditor(FILE, calls);
    const original = vscode.window.visibleTextEditors;
    (vscode.window as any).visibleTextEditors = [editor];
    try {
      dm.clearAll();
    } finally {
      (vscode.window as any).visibleTextEditors = original;
    }
    assert.strictEqual(callsFor(calls, captured()).length, 1);
    assert.ok(calls.every(c => c.ranges.length === 0));
  });
});

suite('DecorationManager: the scratch result', () => {
  const scratchFile = path.join(WS, 'scratch1', 'scratch1.al');
  let dm: DecorationManager;
  let calls: DecorationCall[];

  setup(() => {
    dm = new DecorationManager(__dirname);
    calls = [];
    dm.setScratchResult(scratchResult({
      capturedValues: [capture('s', '5', 0, 'Run', 'scratch1.al')],
      coverage: [{ className: '', filename: 'scratch1.al', lineRate: 0.5, lines: [{ number: 2, hits: 3 }, { number: 4, hits: 0 }] }],
      coverageV2: coverageOf([
        { id: 0, scope: 'Run', line: 2, column: 1, hits: 3 },
        { id: 1, scope: 'Run', line: 3, column: 1, hits: 1 },
        { id: 2, scope: 'Run', line: 4, column: 1, hits: 0 },
      ], 'scratch1.al'),
      structuredMessages: [{ text: 'hello', scopeName: 'Run', statementId: 1 }],
    }), scratchFile, path.dirname(scratchFile));
  });
  teardown(() => dm.dispose());

  test('paints values, messages, hit counts, gutters and dimming into the editor of that scratch file', () => {
    dm.paint(fakeEditor(scratchFile, calls));
    const d = dm as any;
    assert.deepStrictEqual(lastTexts(calls, d.capturedValueDecorationType), ['  s = 5']);
    assert.deepStrictEqual(lastTexts(calls, d.messageDecorationType), ['  \u2192 hello']);
    assert.deepStrictEqual(lastTexts(calls, d.hitCountDecorationType), ['  ran 3\u00D7']);
    assert.strictEqual(lastRanges(calls, d.coveredDecorationType).length, 1);
    assert.strictEqual(lastRanges(calls, d.uncoveredDecorationType).length, 1);
    assert.strictEqual(lastRanges(calls, d.dimmedDecorationType).length, 1, 'the line that did not run is dimmed');
  });

  test('the scratch file is matched whatever the drive-letter case', () => {
    dm.paint(fakeEditor(scratchFile.toUpperCase(), calls));
    assert.deepStrictEqual(lastTexts(calls, (dm as any).capturedValueDecorationType), ['  s = 5']);
  });

  test('never paints into a project file, even with no bucket at all', () => {
    dm.paint(fakeEditor(FILE, calls));
    assert.ok(calls.length > 0, 'the editor is cleared');
    assert.ok(calls.every(c => c.ranges.length === 0));
  });

  test('a project file is painted from the focused bucket, not from the scratch result', () => {
    dm.setTestValues(makeBucket({ id: A, captures: [capture('x', '1', 0)] }, stmtOn(3)));
    dm.setFocusedTest(A);
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastTexts(calls, (dm as any).capturedValueDecorationType), ['  x = 1']);
    assert.deepStrictEqual(lastRanges(calls, (dm as any).coveredDecorationType), [], 'no custom gutter for a test run');
    assert.deepStrictEqual(lastRanges(calls, (dm as any).dimmedDecorationType), [], 'no dimming for a test run');
  });

  test('the scratch editor is not painted from the focused bucket', () => {
    dm.setTestValues(makeBucket({ id: A, captures: [capture('x', '1', 0, 'S', scratchFile)] }, stmtOn(3)));
    dm.setFocusedTest(A);
    dm.paint(fakeEditor(scratchFile, calls));
    assert.deepStrictEqual(lastTexts(calls, (dm as any).capturedValueDecorationType), ['  s = 5']);
  });

  test('a newer scratch result replaces the old one', () => {
    dm.setScratchResult(scratchResult(), scratchFile, path.dirname(scratchFile));
    dm.paint(fakeEditor(scratchFile, calls));
    assert.ok(calls.every(c => c.ranges.length === 0));
  });
});

suite('DecorationManager: how values render', () => {
  function textsFor(values: string[], variableName = 'myInt'): string[] {
    const dm = new DecorationManager(__dirname);
    const calls: DecorationCall[] = [];
    dm.setTestValues(makeBucket({ id: A, captures: values.map(v => capture(variableName, v, 0)) }, stmtOn(1, values.length)));
    dm.setFocusedTest(A);
    dm.paint(fakeEditor(FILE, calls));
    const texts = lastTexts(calls, (dm as any).capturedValueDecorationType);
    dm.dispose();
    return texts;
  }

  test('one value renders plain', () => {
    assert.deepStrictEqual(textsFor(['1']), ['  myInt = 1']);
  });

  test('two values render as the last and how many there were', () => {
    assert.deepStrictEqual(textsFor(['2', '5']), ['  myInt = 5  (last of 2)']);
  });

  test('a loop renders the same way', () => {
    assert.deepStrictEqual(textsFor(['2', '3', '4', '5', '6', '7', '8', '9', '10', '56']), ['  myInt = 56  (last of 10)']);
  });

  test('an empty value is written out', () => {
    assert.deepStrictEqual(textsFor(['']), ['  myInt = (empty)']);
  });

  test('captures of one statement that differ only in the case of the name are one group', () => {
    const dm = new DecorationManager(__dirname);
    const calls: DecorationCall[] = [];
    dm.setTestValues(makeBucket({ id: A, captures: [capture('myint', '1', 0), capture('myInt', '2', 0)] }, stmtOn(1)));
    dm.setFocusedTest(A);
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastTexts(calls, (dm as any).capturedValueDecorationType), ['  myint = 2  (last of 2)']);
    dm.dispose();
  });

  test('a statement table with absolute forward-slash paths places the capture', () => {
    const dm = new DecorationManager(__dirname);
    const calls: DecorationCall[] = [];
    const abs = FILE.replace(/\\/g, '/');
    dm.setTestValues(makeBucket(
      { id: A, captures: [capture('x', '1', 0, 'S', abs)] },
      coverageOf([{ id: 0, scope: 'S', line: 3, column: 1, hits: 1 }], abs),
    ));
    dm.setFocusedTest(A);
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastTexts(calls, (dm as any).capturedValueDecorationType), ['  x = 1']);
    dm.dispose();
  });
});

suite('formatCaptureGroup', () => {
  test('empty array returns empty string', () => {
    assert.strictEqual(formatCaptureGroup([]), '');
  });

  test('single value renders plain', () => {
    assert.strictEqual(formatCaptureGroup(['42']), '42');
  });

  test('two or more values: the last, and how many', () => {
    assert.strictEqual(formatCaptureGroup(['1', '2']), '2  (last of 2)');
    assert.strictEqual(formatCaptureGroup(['2', '3', '4', '56']), '56  (last of 4)');
  });

  test('an empty value is written out, alone or as the last', () => {
    assert.strictEqual(formatCaptureGroup(['']), '(empty)');
    assert.strictEqual(formatCaptureGroup(['a', '']), '(empty)  (last of 2)');
  });
});
