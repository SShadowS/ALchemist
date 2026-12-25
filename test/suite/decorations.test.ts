import * as assert from 'assert';
import * as fs from 'fs';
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

  suite('showInlineValues and showScratchCoverage', () => {
    const scratchFile = path.join(WS, 'scratch1', 'scratch1.al');

    /** Paints FILE with a focused test that failed there and has a value and a hit count. */
    function paintTest(settings: Record<string, unknown>): { calls: DecorationCall[]; dm: any } {
      const calls: DecorationCall[] = [];
      const dm = new DecorationManager(__dirname);
      dm.setTestValues(makeBucket(
        { id: 't', failed: true, message: 'boom', declaration: { file: FILE, procedureLine: 2 }, captures: [capture('x', '7', 0, 'Run')] },
        coverageOf([{ id: 0, scope: 'Run', line: 12, column: 5, hits: 5 }]),
      ));
      dm.setFocusedTest('t');
      withSettings(settings, () => dm.paint(fakeEditor(FILE, calls)));
      dm.dispose();
      return { calls, dm };
    }

    /** Paints a scratch file with a value, a message, a failure, a hit count, a line that ran and one that did not. */
    function paintScratch(settings: Record<string, unknown>): { calls: DecorationCall[]; dm: any } {
      const calls: DecorationCall[] = [];
      const dm = new DecorationManager(__dirname);
      dm.setScratchResult(scratchResult({
        capturedValues: [capture('s', '5', 0, 'Run', 'scratch1.al')],
        coverageV2: coverageOf([{ id: 0, scope: 'Run', line: 2, column: 1, hits: 3 }], 'scratch1.al'),
        coverage: [{ className: 'Scratch', filename: 'scratch1.al', lineRate: 0.5, lines: [{ number: 2, hits: 3 }, { number: 4, hits: 0 }] }],
        structuredMessages: [{ text: 'hello', scopeName: 'Run', statementId: 0 }],
        tests: [{ name: 'OnRun', status: 'failed', durationMs: 1, message: 'div by zero', stackTrace: undefined, alSourceLine: 7, alSourceColumn: undefined }],
      }), scratchFile, path.dirname(scratchFile));
      withSettings(settings, () => dm.paint(fakeEditor(scratchFile, calls)));
      dm.dispose();
      return { calls, dm };
    }

    for (const value of [true, undefined]) {
      test(`showInlineValues=${value} paints the value, the failure mark and the hit count of a test`, () => {
        const { calls, dm } = paintTest({ showInlineValues: value });
        assert.deepStrictEqual(lastTexts(calls, dm.capturedValueDecorationType), ['  x = 7']);
        assert.deepStrictEqual(lastTexts(calls, dm.errorMessageDecorationType), ['  ✗ boom']);
        assert.strictEqual(lastRanges(calls, dm.errorLineDecorationType).length, 1);
        assert.deepStrictEqual(lastTexts(calls, dm.hitCountDecorationType), ['  ran 5× in all tests']);
      });
    }

    test('showInlineValues=false hides the value and the failure mark of a test, and keeps the hit count', () => {
      const { calls, dm } = paintTest({ showInlineValues: false });
      assert.deepStrictEqual(lastRanges(calls, dm.capturedValueDecorationType), []);
      assert.deepStrictEqual(lastRanges(calls, dm.errorMessageDecorationType), []);
      assert.deepStrictEqual(lastRanges(calls, dm.errorLineDecorationType), []);
      assert.deepStrictEqual(lastTexts(calls, dm.hitCountDecorationType), ['  ran 5× in all tests']);
    });

    test('with both on a scratch file gets everything', () => {
      const { calls, dm } = paintScratch({});
      assert.deepStrictEqual(lastTexts(calls, dm.capturedValueDecorationType), ['  s = 5']);
      assert.deepStrictEqual(lastTexts(calls, dm.messageDecorationType), ['  → hello']);
      assert.deepStrictEqual(lastTexts(calls, dm.errorMessageDecorationType), ['  ✗ div by zero']);
      assert.deepStrictEqual(lastTexts(calls, dm.hitCountDecorationType), ['  ran 3×']);
      assert.strictEqual(lastRanges(calls, dm.coveredDecorationType).length, 1);
      assert.strictEqual(lastRanges(calls, dm.uncoveredDecorationType).length, 1);
      assert.strictEqual(lastRanges(calls, dm.dimmedDecorationType).length, 1);
    });

    test('showInlineValues=false hides the value, the message and the failure mark of a scratch run, and nothing else', () => {
      const { calls, dm } = paintScratch({ showInlineValues: false });
      assert.deepStrictEqual(lastRanges(calls, dm.capturedValueDecorationType), []);
      assert.deepStrictEqual(lastRanges(calls, dm.messageDecorationType), []);
      assert.deepStrictEqual(lastRanges(calls, dm.errorMessageDecorationType), []);
      assert.deepStrictEqual(lastRanges(calls, dm.errorLineDecorationType), []);
      assert.deepStrictEqual(lastTexts(calls, dm.hitCountDecorationType), ['  ran 3×']);
      assert.strictEqual(lastRanges(calls, dm.coveredDecorationType).length, 1);
      assert.strictEqual(lastRanges(calls, dm.dimmedDecorationType).length, 1);
    });

    test('showScratchCoverage=false hides the gutter and the dimming of a scratch run, and nothing else', () => {
      const { calls, dm } = paintScratch({ showScratchCoverage: false });
      assert.deepStrictEqual(lastRanges(calls, dm.coveredDecorationType), []);
      assert.deepStrictEqual(lastRanges(calls, dm.uncoveredDecorationType), []);
      assert.deepStrictEqual(lastRanges(calls, dm.dimmedDecorationType), []);
      assert.deepStrictEqual(lastTexts(calls, dm.capturedValueDecorationType), ['  s = 5']);
      assert.deepStrictEqual(lastTexts(calls, dm.messageDecorationType), ['  → hello']);
      assert.deepStrictEqual(lastTexts(calls, dm.errorMessageDecorationType), ['  ✗ div by zero']);
      assert.deepStrictEqual(lastTexts(calls, dm.hitCountDecorationType), ['  ran 3×']);
    });

    test('showScratchCoverage=false changes nothing on a test paint', () => {
      const on = paintTest({});
      const off = paintTest({ showScratchCoverage: false });
      const shape = (r: { calls: DecorationCall[]; dm: any }) => r.calls.map(c => c.ranges.map(o => o.renderOptions?.after.contentText ?? o.range.start.line));
      assert.deepStrictEqual(shape(off), shape(on));
    });

    test('the settings of before the rename are not read', () => {
      const { calls, dm } = paintScratch({
        showCapturedValues: false, showInlineMessages: false, showGutterCoverage: false, dimUncoveredLines: false,
      });
      assert.deepStrictEqual(lastTexts(calls, dm.capturedValueDecorationType), ['  s = 5']);
      assert.deepStrictEqual(lastTexts(calls, dm.messageDecorationType), ['  → hello']);
      assert.strictEqual(lastRanges(calls, dm.coveredDecorationType).length, 1);
      assert.strictEqual(lastRanges(calls, dm.dimmedDecorationType).length, 1);
    });
  });

  test('every inline text has the inline background, a colour the manifest declares: code and ALchemist text do not look alike', () => {
    const dm: any = new DecorationManager(__dirname);
    const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8'));
    assert.ok(manifest.contributes.colors.some((c: { id: string }) => c.id === 'alchemist.inlineBackground'));
    for (const type of [dm.capturedValueDecorationType, dm.messageDecorationType, dm.errorMessageDecorationType, dm.hitCountDecorationType]) {
      assert.strictEqual(type.options.after.backgroundColor?.id, 'alchemist.inlineBackground');
    }
    dm.dispose();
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

    test('a failed test that is no longer in the tree loses its bucket, and its mark with it', () => {
      dm.setTestValues(makeBucket({ id: 'gone', failed: true, message: 'old', declaration: { file: TESTS, procedureLine: 9 } }));
      dm.setTestValues(makeBucket({ id: 'kept', failed: true, message: 'new', declaration: { file: TESTS, procedureLine: 21 } }));
      dm.keepTests(id => id === 'kept');
      dm.paint(fakeEditor(TESTS, calls));
      assert.deepStrictEqual(gutterLines(), [21]);
      assert.deepStrictEqual(lastTexts(calls, text()), ['  ✗ new']);
      assert.deepStrictEqual(dm.getBuckets().map(b => b.id), ['kept']);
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
      assert.deepStrictEqual(lastRanges(calls, text()), [], 'VS Code shows the message of a placed failure itself');

      calls.length = 0;
      dm.paint(fakeEditor(TESTS, calls));
      assert.deepStrictEqual(gutterLines(), []);
      assert.deepStrictEqual(lastRanges(calls, text()), []);
    });

    test('a failure position with no column still gets its gutter mark, and no second message', () => {
      dm.setTestValues(makeBucket({ id: 'f', failed: true, message: 'boom', failure: { file: TESTS, line: 3 } }));
      dm.paint(fakeEditor(TESTS, calls));
      assert.deepStrictEqual(lastRanges(calls, text()), []);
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

    test('showInlineValues=false paints no mark', () => {
      dm.setTestValues(makeBucket({ id: 'f', failed: true, message: 'm', declaration: { file: TESTS, procedureLine: 9 } }));
      withSettings({ showInlineValues: false }, () => dm.paint(fakeEditor(TESTS, calls)));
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

  suite('stale values', () => {
    const OTHER = path.join(WS, 'src', 'Other.al');
    const scratchFile = path.join(WS, 'scratch1', 'scratch1.al');
    let dm: DecorationManager;
    let calls: DecorationCall[];

    /** The color id of every inline text the last paint of `file` set. */
    function colors(file: string): Array<string | undefined> {
      calls.length = 0;
      dm.paint(fakeEditor(file, calls));
      return calls.flatMap(c => c.ranges).filter(r => r.renderOptions?.after).map(r => r.renderOptions.after.color?.id);
    }

    setup(() => {
      dm = new DecorationManager(__dirname);
      calls = [];
      ran();
      dm.setFocusedTest('t');
    });
    teardown(() => dm.dispose());

    /** Test `t` ran: a value, a hit count and a failure mark in FILE; a value and a hit count in OTHER. */
    function ran(): void {
      dm.setTestValues(makeBucket(
        {
          id: 't', failed: true, message: 'boom', declaration: { file: FILE, procedureLine: 4 },
          captures: [capture('x', '7', 0), capture('y', '8', 0, 'S', OTHER)],
        },
        [
          ...coverageOf([{ id: 0, scope: 'S', line: 3, column: 1, hits: 4 }]),
          ...coverageOf([{ id: 0, scope: 'S', line: 3, column: 1, hits: 4 }], 'src/Other.al'),
        ],
      ));
    }

    test('nothing is dimmed before an edit', () => {
      assert.deepStrictEqual(colors(FILE), [undefined, undefined, undefined]);
    });

    test('after an edit every inline text of that document is dimmed, and no other document', () => {
      dm.markStale(FILE);
      assert.deepStrictEqual(colors(FILE), ['disabledForeground', 'disabledForeground', 'disabledForeground']);
      assert.deepStrictEqual(colors(OTHER), [undefined, undefined]);
    });

    test('the file is matched whatever the drive-letter case and slashes', () => {
      dm.markStale(FILE.toUpperCase().replace(/\\/g, '/'));
      assert.deepStrictEqual(colors(FILE), ['disabledForeground', 'disabledForeground', 'disabledForeground']);
    });

    test('markStale is true on the first edit only', () => {
      assert.strictEqual(dm.markStale(FILE), true);
      assert.strictEqual(dm.markStale(FILE), false);
      assert.strictEqual(dm.markStale(OTHER), true);
    });

    test('no decoration type is added for it', () => {
      const original = vscode.window.createTextEditorDecorationType;
      let created = 0;
      (vscode.window as any).createTextEditorDecorationType = (o: any) => { created++; return (original as any)(o); };
      try {
        new DecorationManager(__dirname).dispose();
      } finally {
        (vscode.window as any).createTextEditorDecorationType = original;
      }
      assert.strictEqual(created, 9);
    });

    test('a scratch file dims its values and messages too', () => {
      dm.setScratchResult(scratchResult({
        capturedValues: [capture('s', '5', 0, 'Run', 'scratch1.al')],
        coverageV2: coverageOf([{ id: 0, scope: 'Run', line: 2, column: 1, hits: 3 }], 'scratch1.al'),
        structuredMessages: [{ text: 'hello', scopeName: 'Run', statementId: 0 }],
      }), scratchFile, path.dirname(scratchFile));
      dm.markStale(scratchFile);
      assert.deepStrictEqual(colors(scratchFile), ['disabledForeground', 'disabledForeground', 'disabledForeground']);
    });

    test('a run that started after the edit, in a folder that holds the file, clears it', () => {
      dm.markStale(FILE);
      assert.strictEqual(dm.clearStale(dm.stamp(), [path.join(WS, 'elsewhere'), WS]), true);
      assert.deepStrictEqual(colors(FILE), [undefined, undefined, undefined]);
      assert.strictEqual(dm.markStale(FILE), true, 'the next edit is a first edit again');
    });

    test('a run that started before the edit does not', () => {
      const startedAt = dm.stamp();
      dm.markStale(FILE);
      assert.strictEqual(dm.clearStale(startedAt, [WS]), false);
      assert.deepStrictEqual(colors(FILE), ['disabledForeground', 'disabledForeground', 'disabledForeground']);
    });

    test('a file that had unsaved edits when the run started stays stale: the runner read the file on disk', () => {
      dm.markStale(FILE);
      assert.strictEqual(dm.clearStale(dm.stamp(), [WS], [FILE.toUpperCase()]), false);
      assert.deepStrictEqual(colors(FILE), ['disabledForeground', 'disabledForeground', 'disabledForeground']);
      assert.strictEqual(dm.clearStale(dm.stamp(), [WS], []), true, 'saved before the next run');
    });

    test('an edit during the run keeps a file stale that was stale before it', () => {
      dm.markStale(FILE);
      const startedAt = dm.stamp();
      dm.markStale(FILE);
      assert.strictEqual(dm.clearStale(startedAt, [WS]), false);
    });

    test('a run of folders that do not hold the file does not', () => {
      dm.markStale(FILE);
      assert.strictEqual(dm.clearStale(dm.stamp(), [path.join(WS, 'elsewhere'), `${WS}2`, path.join(WS, 'sr')]), false);
      assert.strictEqual(dm.clearStale(dm.stamp(), []), false);
    });

    test('only the files of the run are cleared', () => {
      dm.markStale(FILE);
      dm.markStale(scratchFile);
      assert.strictEqual(dm.clearStale(dm.stamp(), [path.join(WS, 'src')]), true);
      assert.strictEqual(dm.markStale(scratchFile), false, 'still stale');
    });

    test('a scratch file is cleared by its own run', () => {
      dm.markStale(scratchFile);
      assert.strictEqual(dm.clearStale(dm.stamp(), [scratchFile.toUpperCase()]), true);
    });

    test('Clear Results forgets the edits', () => {
      dm.markStale(FILE);
      dm.clearAll();
      assert.strictEqual(dm.markStale(FILE), true);
    });

    suite('the lines of the last run follow the edits', () => {
      /** An edit that replaces (sl, sc)-(el, ec) with `text`. Lines and columns are 0-based. */
      const edit = (sl: number, sc: number, el: number, ec: number, text: string) =>
        ({ range: { start: { line: sl, character: sc }, end: { line: el, character: ec } }, text });
      /** The 0-based line of every inline text and gutter mark the last paint of FILE set. */
      function rows(): number[] {
        calls.length = 0;
        dm.paint(fakeEditor(FILE, calls));
        return calls.flatMap(c => c.ranges).map(r => r.range.start.line);
      }
      // The value and the hit count on line 3, the failure text and its gutter mark on line 5: rows 2, 2, 4, 4.
      const sorted = () => rows().sort((a, b) => a - b);

      test('before an edit they are where the run had them', () => {
        assert.deepStrictEqual(sorted(), [2, 2, 4, 4]);
        assert.strictEqual(dm.lineNow(FILE, 3), 3);
      });

      test('Enter at the end of a line above moves them all down one line', () => {
        dm.markStale(FILE, [edit(1, 10, 1, 10, '\n    ')]);
        assert.deepStrictEqual(sorted(), [3, 3, 5, 5]);
        assert.strictEqual(dm.lineNow(FILE, 3), 4);
      });

      test('Enter at the end of their own line leaves them, and moves what is below', () => {
        dm.markStale(FILE, [edit(2, 10, 2, 10, '\n')]);
        assert.deepStrictEqual(sorted(), [2, 2, 5, 5]);
      });

      test('Enter at column 0 of their line moves them with the statement', () => {
        dm.markStale(FILE, [edit(2, 0, 2, 0, '\n')]);
        assert.deepStrictEqual(sorted(), [3, 3, 5, 5]);
      });

      test('Enter in the indentation of their line moves them too', () => {
        dm.markStale(FILE, [edit(2, 4, 2, 4, '\n    ')], () => '    ');
        assert.deepStrictEqual(sorted(), [3, 3, 5, 5]);
      });

      test('Enter after text on their line leaves them', () => {
        dm.markStale(FILE, [edit(2, 4, 2, 4, '\n')], () => 'x :=');
        assert.deepStrictEqual(sorted(), [2, 2, 5, 5]);
      });

      test('an edit below them, and typing inside a line, move nothing', () => {
        dm.markStale(FILE, [edit(8, 0, 8, 0, '\n\n'), edit(2, 3, 2, 3, 'abc')]);
        assert.deepStrictEqual(sorted(), [2, 2, 4, 4]);
      });

      test('a deleted line takes its texts with it and pulls up what is below', () => {
        dm.markStale(FILE, [edit(2, 0, 3, 0, '')]);
        assert.deepStrictEqual(sorted(), [3, 3]);
        assert.strictEqual(dm.lineNow(FILE, 3), undefined);
      });

      test('edits add up, and an undo puts the lines back', () => {
        dm.markStale(FILE, [edit(0, 0, 0, 0, 'a\nb\n')]);
        dm.markStale(FILE, [edit(1, 1, 1, 1, '\n')]);
        assert.deepStrictEqual(sorted(), [5, 5, 7, 7]);
        dm.markStale(FILE, [edit(1, 1, 2, 0, '')]);
        dm.markStale(FILE, [edit(0, 0, 2, 0, '')]);
        assert.deepStrictEqual(sorted(), [2, 2, 4, 4]);
      });

      test('two edits of one event are both in the positions of the text before it', () => {
        dm.markStale(FILE, [edit(0, 0, 0, 0, '\n'), edit(3, 0, 3, 0, '\n')]);
        assert.deepStrictEqual(sorted(), [3, 3, 6, 6]);
      });

      test('another file keeps its lines', () => {
        dm.markStale(OTHER, [edit(0, 0, 0, 0, '\n\n')]);
        assert.deepStrictEqual(sorted(), [2, 2, 4, 4]);
      });

      test('a run that started after the edits has the lines of the text as it is: the edits are forgotten', () => {
        dm.markStale(FILE, [edit(0, 0, 0, 0, '\n')]);
        const startedAt = dm.stamp();
        ran();
        dm.clearStale(startedAt, [WS]);
        assert.deepStrictEqual(sorted(), [2, 2, 4, 4]);
      });

      test('a run that started between two edits keeps only the later one', () => {
        dm.markStale(FILE, [edit(0, 0, 0, 0, '\n')]);
        const startedAt = dm.stamp();
        dm.markStale(FILE, [edit(0, 0, 0, 0, '\n\n')]);
        ran();
        assert.strictEqual(dm.clearStale(startedAt, [WS]), false, 'still stale');
        assert.deepStrictEqual(sorted(), [4, 4, 6, 6]);
      });

      test('a stopped run: the test that finished has the lines of the text the run started with', () => {
        dm.markStale(FILE, [edit(0, 0, 0, 0, '\n')]);
        dm.stamp();
        ran();
        assert.deepStrictEqual(sorted(), [2, 2, 4, 4]);
        assert.strictEqual(dm.isStale(FILE), true, 'no run completed');
      });

      /** Test `u`, which is not run again: its failure mark is on line 7 of FILE. */
      const other = () => dm.setTestValues(makeBucket({ id: 'u', failed: true, message: 'u', declaration: { file: FILE, procedureLine: 6 } }));

      test('a run of some tests: a test that did not run keeps its lines following the edits from before it', () => {
        other();
        dm.markStale(FILE, [edit(0, 0, 0, 0, '\n')]);
        const startedAt = dm.stamp();
        ran();
        assert.strictEqual(dm.clearStale(startedAt, [WS]), true);
        // `t` where the run had it, the mark and text of `u` one row down.
        assert.deepStrictEqual(sorted(), [2, 2, 4, 4, 7, 7]);
        assert.strictEqual(dm.lineNow(FILE, 3), 3);
        assert.strictEqual(dm.lineNow(FILE, 3, 'u'), 4);
        dm.setFocusedTest('u');
        assert.strictEqual(dm.lineNow(FILE, 3), 4, 'the focused test is the one a file shows');
        // The hit count and the failure mark of `t` stay on its own rows.
        assert.deepStrictEqual(sorted(), [2, 4, 4, 7, 7]);
        dm.setFocusedTest('t');

        const again = dm.stamp();
        other();
        dm.clearStale(again, [WS]);
        assert.deepStrictEqual(sorted(), [2, 2, 4, 4, 6, 6]);
      });

      test('a file with unsaved edits when the run started keeps the edits since it last ran saved, and only those', () => {
        other();
        dm.markStale(FILE, [edit(0, 0, 0, 0, '\n')]);
        const first = dm.stamp([FILE]);
        ran();
        assert.strictEqual(dm.clearStale(first, [WS], [FILE]), false);
        assert.deepStrictEqual(sorted(), [3, 3, 5, 5, 7, 7], 'the runner read the file on disk');

        const saved = dm.stamp();
        ran();
        dm.clearStale(saved, [WS]);
        assert.deepStrictEqual(sorted(), [2, 2, 4, 4, 7, 7]);

        dm.markStale(FILE, [edit(0, 0, 0, 0, '\n\n')]);
        const unsaved = dm.stamp([FILE.toUpperCase()]);
        ran();
        dm.clearStale(unsaved, [WS], [FILE]);
        assert.deepStrictEqual(sorted(), [4, 4, 6, 6, 9, 9], '`u` still follows the first edit too');
      });

      test('a test that left the tree no longer holds edits back', () => {
        other();
        dm.markStale(FILE, [edit(0, 0, 0, 0, '\n')]);
        dm.keepTests(id => id === 't');
        assert.strictEqual(dm.lineNow(FILE, 7, 'u'), 8, 'until a run ends');
        const startedAt = dm.stamp();
        ran();
        dm.clearStale(startedAt, [WS]);
        assert.strictEqual(dm.lineNow(FILE, 7, 'u'), 7);
      });

      test('a line that no longer fits the document is not painted', () => {
        dm.markStale(FILE, [edit(0, 0, 0, 0, '\n'.repeat(36))]);
        assert.deepStrictEqual(sorted(), [38, 38]);
      });
    });
  });

  suite('hasResults', () => {
    test('true with a bucket or a scratch result, false after Clear Results', () => {
      const dm = new DecorationManager(__dirname);
      assert.strictEqual(dm.hasResults(), false);
      dm.setTestValues(makeBucket({ id: 't' }));
      assert.strictEqual(dm.hasResults(), true);
      dm.clearAll();
      assert.strictEqual(dm.hasResults(), false);
      dm.setScratchResult(scratchResult(), path.join(WS, 's.al'), WS);
      assert.strictEqual(dm.hasResults(), true);
      dm.clearAll();
      assert.strictEqual(dm.hasResults(), false);
      dm.dispose();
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
