import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { DecorationManager, distributeMessages, messagesByLine } from '../../src/editor/decorations';
import { FileStatementIndex } from '../../src/execution/coverageModel';
import {
  WS, FILE, TESTS, DecorationCall, fakeEditor, callsFor, lastRanges, lastTexts, capture, coverageOf, makeBucket, scratchResult,
} from '../helpers/decorationFakes';

suite('Decorations', () => {
  suite('distributeMessages', () => {
    test('single call single message', () => {
      const result = distributeMessages(1, ['hello']);
      assert.strictEqual(result.get(0)!.display, 'hello');
      assert.strictEqual(result.get(0)!.allValues, undefined);
    });

    test('single call multiple messages shows compact format', () => {
      const msgs = ['Count: 1', 'Count: 2', 'Count: 3', 'Count: 4', 'Count: 5'];
      const result = distributeMessages(1, msgs);
      const entry = result.get(0)!;
      assert.ok(entry.display.includes('Count: 1'));
      assert.ok(entry.display.includes('Count: 5'));
      assert.ok(entry.display.includes('\u00D75')); // x5
      assert.strictEqual(entry.allValues!.length, 5);
    });

    test('two calls two messages', () => {
      const result = distributeMessages(2, ['hello', 'world']);
      assert.strictEqual(result.get(0)!.display, 'hello');
      assert.strictEqual(result.get(1)!.display, 'world');
    });

    test('three calls twelve messages distributes correctly', () => {
      const msgs = ['Hello', 'C:1', 'C:2', 'C:3', 'C:4', 'C:5', 'C:6', 'C:7', 'C:8', 'C:9', 'C:10', 'World'];
      const result = distributeMessages(3, msgs);
      // First call -> first message
      assert.strictEqual(result.get(0)!.display, 'Hello');
      // Last call -> last message
      assert.strictEqual(result.get(2)!.display, 'World');
      // Middle call -> compact format with all 10 loop values
      const middle = result.get(1)!;
      assert.ok(middle.display.includes('C:1'));
      assert.ok(middle.display.includes('C:10'));
      assert.ok(middle.display.includes('\u00D710')); // x10
    });

    test('two values uses pipe separator', () => {
      const result = distributeMessages(1, ['a', 'b']);
      assert.strictEqual(result.get(0)!.display, 'a | b');
    });

    test('three values uses pipe separator', () => {
      const result = distributeMessages(1, ['a', 'b', 'c']);
      assert.strictEqual(result.get(0)!.display, 'a | b | c');
    });

    test('empty messages returns empty map', () => {
      const result = distributeMessages(2, []);
      assert.strictEqual(result.size, 0);
    });

    test('zero calls returns empty map', () => {
      const result = distributeMessages(0, ['hello']);
      assert.strictEqual(result.size, 0);
    });
  });

  /** Runs `fn` with some `alchemist` settings set; the others keep their defaults. */
  function withSettings(settings: Record<string, unknown>, fn: () => void): void {
    const original = vscode.workspace.getConfiguration;
    (vscode.workspace as any).getConfiguration = () => ({
      get: (key: string, dflt: any) => (settings[key] !== undefined ? settings[key] : dflt),
    });
    try { fn(); } finally { (vscode.workspace as any).getConfiguration = original; }
  }

  suite('showCapturedValues', () => {
    function paint(showCapturedValues: boolean | undefined): { calls: DecorationCall[]; dm: any } {
      const calls: DecorationCall[] = [];
      const dm = new DecorationManager(__dirname);
      dm.setTestValues(makeBucket(
        { id: 't', captures: [capture('x', '7', 0, 'Run')] },
        coverageOf([{ id: 0, scope: 'Run', line: 12, column: 5, hits: 5 }]),
      ));
      dm.setFocusedTest('t');
      withSettings({ showCapturedValues }, () => dm.paint(fakeEditor(FILE, calls)));
      dm.dispose();
      return { calls, dm };
    }

    test('false paints no captured value and still paints hit counts', () => {
      const { calls, dm } = paint(false);
      assert.deepStrictEqual(lastRanges(calls, dm.capturedValueDecorationType), []);
      assert.strictEqual(lastRanges(calls, dm.hitCountDecorationType).length, 1);
    });

    for (const value of [true, undefined]) {
      test(`${value} paints the captured value and the hit count`, () => {
        const { calls, dm } = paint(value);
        assert.deepStrictEqual(lastTexts(calls, dm.capturedValueDecorationType), ['  x = 7']);
        assert.strictEqual(lastRanges(calls, dm.hitCountDecorationType).length, 1);
      });
    }
  });

  suite('failure marks', () => {
    const LIB = path.join(WS, 'src', 'Lib.al');
    let dm: DecorationManager;
    let calls: DecorationCall[];
    const gutter = () => (dm as any).errorLineDecorationType;
    const text = () => (dm as any).errorMessageDecorationType;
    /** The 0-based lines of the last red-gutter call. */
    const gutterLines = () => lastRanges(calls, gutter()).map(r => r.range.start.line);

    setup(() => {
      dm = new DecorationManager(__dirname);
      calls = [];
    });
    teardown(() => dm.dispose());

    test('a failed test with no source position is marked on its procedure line, with the message', () => {
      dm.setTestValues(makeBucket({ id: 'f', failed: true, message: 'expected 6', declaration: { file: TESTS, procedureLine: 9 } }));
      dm.paint(fakeEditor(TESTS, calls));
      assert.deepStrictEqual(gutterLines(), [9]);
      assert.deepStrictEqual(lastTexts(calls, text()), ['  ✗ expected 6']);
      assert.strictEqual(lastRanges(calls, text())[0].range.start.line, 9);
    });

    test('a failed test is marked without being the focused test', () => {
      dm.setTestValues(makeBucket({ id: 'f', failed: true, message: 'm', declaration: { file: TESTS, procedureLine: 9 } }));
      dm.setTestValues(makeBucket({ id: 'p' }));
      dm.setFocusedTest('p');
      dm.paint(fakeEditor(TESTS, calls));
      assert.deepStrictEqual(gutterLines(), [9]);
    });

    test('two failed tests in one file both keep the red gutter: one call, two ranges', () => {
      dm.setTestValues(makeBucket({ id: 'f1', failed: true, message: 'one', declaration: { file: TESTS, procedureLine: 9 } }));
      dm.setTestValues(makeBucket({ id: 'f2', failed: true, message: 'two', declaration: { file: TESTS, procedureLine: 21 } }));
      dm.paint(fakeEditor(TESTS, calls));
      const gutterCalls = callsFor(calls, gutter());
      assert.strictEqual(gutterCalls.length, 2, 'the clear, then one call with every range');
      assert.deepStrictEqual(gutterCalls[0].ranges, []);
      assert.deepStrictEqual(gutterLines(), [9, 21]);
      assert.deepStrictEqual(lastTexts(calls, text()), ['  ✗ one', '  ✗ two']);
    });

    test('a failure with file and line in another file is marked there and not on the declaration', () => {
      dm.setTestValues(makeBucket({
        id: 'f', failed: true, message: 'boom',
        failure: { file: LIB, line: 14, column: 5 },
        declaration: { file: TESTS, procedureLine: 9 },
      }));
      dm.paint(fakeEditor(LIB, calls));
      assert.deepStrictEqual(gutterLines(), [13], '1-based line 14');
      assert.strictEqual(lastRanges(calls, text())[0].range.start.character, 4, '1-based column 5');

      calls.length = 0;
      dm.paint(fakeEditor(TESTS, calls));
      assert.deepStrictEqual(gutterLines(), []);
      assert.deepStrictEqual(lastRanges(calls, text()), []);
    });

    test('a failure position with no column starts at column 0', () => {
      dm.setTestValues(makeBucket({ id: 'f', failed: true, message: 'boom', failure: { file: TESTS, line: 3 } }));
      dm.paint(fakeEditor(TESTS, calls));
      assert.strictEqual(lastRanges(calls, text())[0].range.start.character, 0);
      assert.deepStrictEqual(gutterLines(), [2]);
    });

    test('a failed test with no message still gets its mark', () => {
      dm.setTestValues(makeBucket({ id: 'f', failed: true, declaration: { file: TESTS, procedureLine: 9 } }));
      dm.paint(fakeEditor(TESTS, calls));
      assert.deepStrictEqual(lastTexts(calls, text()), ['  ✗ Test failed']);
    });

    test('a passed bucket has no mark', () => {
      dm.setTestValues(makeBucket({ id: 'p', message: 'left over', declaration: { file: TESTS, procedureLine: 9 } }));
      dm.paint(fakeEditor(TESTS, calls));
      assert.deepStrictEqual(gutterLines(), []);
      assert.deepStrictEqual(lastRanges(calls, text()), []);
    });

    test('a mark past the end of the document is left out', () => {
      dm.setTestValues(makeBucket({ id: 'f', failed: true, message: 'm', declaration: { file: TESTS, procedureLine: 400 } }));
      dm.paint(fakeEditor(TESTS, calls));
      assert.deepStrictEqual(gutterLines(), []);
    });

    test('a test that passes on the next run loses its mark', () => {
      dm.setTestValues(makeBucket({ id: 'f', failed: true, message: 'm', declaration: { file: TESTS, procedureLine: 9 } }));
      dm.setTestValues(makeBucket({ id: 'f', declaration: { file: TESTS, procedureLine: 9 } }));
      dm.paint(fakeEditor(TESTS, calls));
      assert.deepStrictEqual(gutterLines(), []);
    });

    test('showInlineMessages=false paints no mark', () => {
      dm.setTestValues(makeBucket({ id: 'f', failed: true, message: 'm', declaration: { file: TESTS, procedureLine: 9 } }));
      withSettings({ showInlineMessages: false }, () => dm.paint(fakeEditor(TESTS, calls)));
      assert.strictEqual(callsFor(calls, gutter()).length, 1, 'only the clear');
      assert.deepStrictEqual(lastRanges(calls, text()), []);
    });

    test('a scratch failure is marked on the line the runner gave', () => {
      const scratchFile = path.join(WS, 'scratch1', 'scratch1.al');
      const failed = (alSourceLine: number | undefined, message: string | undefined) => ({
        name: 'OnRun', status: 'failed' as const, durationMs: 1, message, stackTrace: '[AL line 30 in OnRun]',
        alSourceLine, alSourceColumn: alSourceLine === undefined ? undefined : 3,
      });
      dm.setScratchResult(scratchResult({
        tests: [failed(7, 'div by zero'), failed(undefined, 'no position'), failed(9, undefined), failed(8, 'second')],
      }), scratchFile, path.dirname(scratchFile));
      dm.paint(fakeEditor(scratchFile, calls));
      assert.deepStrictEqual(gutterLines(), [6, 7], 'no line from the stack text, and none without a message');
      assert.strictEqual(callsFor(calls, gutter()).length, 2);
      assert.deepStrictEqual(lastTexts(calls, text()), ['  ✗ div by zero', '  ✗ second']);
      assert.strictEqual(lastRanges(calls, text())[0].range.start.character, 2);
    });
  });

  suite('messagesByLine', () => {
    const index = new FileStatementIndex([
      { id: 4, scope: 'OnRun', line: 9, column: 13, hits: 3 },
      { id: 6, scope: 'OnRun', line: 12, column: 9, hits: 1 },
      { id: 4, scope: 'Other', line: 30, column: 9, hits: 1 },
    ]);

    test('a message lands on the line of its statement, in order', () => {
      const lines = messagesByLine([
        { text: 'a', scopeName: 'OnRun', statementId: 4 },
        { text: 'b', scopeName: 'OnRun', statementId: 4 },
        { text: 'end', scopeName: 'OnRun', statementId: 6 },
      ], index);
      assert.deepStrictEqual([...lines], [[9, ['a', 'b']], [12, ['end']]]);
    });

    test('the scope decides between equal ids, case-insensitively', () => {
      const lines = messagesByLine([{ text: 'x', scopeName: 'OTHER', statementId: 4 }], index);
      assert.deepStrictEqual([...lines], [[30, ['x']]]);
    });

    test('a message with no statement, or one of another file, is left out', () => {
      const lines = messagesByLine([
        { text: 'no id', scopeName: 'OnRun' },
        { text: 'unknown', scopeName: 'OnRun', statementId: 99 },
        { text: 'no scope', statementId: 4 },
      ], index);
      assert.strictEqual(lines.size, 0);
    });
  });
});
