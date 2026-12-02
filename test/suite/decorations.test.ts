import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { DecorationManager, distributeMessages, messagesByLine } from '../../src/editor/decorations';
import { FileStatementIndex } from '../../src/execution/coverageModel';
import { ExecutionResult } from '../../src/runner/outputParser';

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

  suite('showCapturedValues', () => {
    const WS = path.resolve('/ws');
    const FILE = path.join(WS, 'src', 'Foo.al');
    type Call = { type: any; ranges: any[] };

    /** The last ranges set for the decoration type whose text color id ends in `colorId`. */
    const lastRanges = (calls: Call[], colorId: string): any[] =>
      calls.filter(c => String(c.type?.options?.after?.color?.id ?? '').endsWith(colorId)).pop()?.ranges ?? [];

    function paint(showCapturedValues: boolean | undefined): Call[] {
      const calls: Call[] = [];
      const editor: any = {
        document: {
          uri: { fsPath: FILE },
          lineCount: 40,
          lineAt: (i: number) => ({ text: '', range: { start: { line: i, character: 0 }, end: { line: i, character: 10 } } }),
        },
        setDecorations: (type: any, ranges: any[]) => { calls.push({ type, ranges }); },
      };
      const result: ExecutionResult = {
        mode: 'scratch', tests: [], messages: [], stderrOutput: [], summary: undefined, coverage: [],
        exitCode: 0, durationMs: 1, cached: false, iterations: [],
        capturedValues: [{ scopeName: 'Run', sourceFile: 'src/Foo.al', variableName: 'x', value: '7', statementId: 0 }],
        coverageV2: [{
          file: 'src/Foo.al', lines: [{ line: 12, hits: 5 }], totalStatements: 1, hitStatements: 1,
          statements: [{ id: 0, scope: 'Run', line: 12, column: 5, hits: 5 }],
        }],
      };
      const original = vscode.workspace.getConfiguration;
      (vscode.workspace as any).getConfiguration = () => ({
        get: (key: string, dflt: any) => (key === 'showCapturedValues' && showCapturedValues !== undefined ? showCapturedValues : dflt),
      });
      const dm = new DecorationManager(__dirname);
      try {
        dm.applyResults(editor, result, WS);
      } finally {
        (vscode.workspace as any).getConfiguration = original;
        dm.dispose();
      }
      return calls;
    }

    test('false paints no captured value and still paints hit counts', () => {
      const calls = paint(false);
      assert.deepStrictEqual(lastRanges(calls, 'capturedValueForeground'), []);
      assert.strictEqual(lastRanges(calls, 'hitCountForeground').length, 1);
    });

    for (const value of [true, undefined]) {
      test(`${value} paints the captured value and the hit count`, () => {
        const calls = paint(value);
        const captured = lastRanges(calls, 'capturedValueForeground');
        assert.strictEqual(captured.length, 1);
        assert.strictEqual(captured[0].renderOptions.after.contentText, '  x = 7');
        assert.strictEqual(lastRanges(calls, 'hitCountForeground').length, 1);
      });
    }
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
