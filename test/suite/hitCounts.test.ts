import * as assert from 'assert';
import * as vscode from 'vscode';
import { DecorationManager } from '../../src/editor/decorations';
import { FileCoverage } from '../../src/execution/protocolV2Types';
import { FILE, DecorationCall, fakeEditor, callsFor, lastRanges, lastTexts, makeBucket } from '../helpers/decorationFakes';

/** A statement table for Foo.al whose one statement on line 12 ran `hits` times. */
const ran = (hits: number): FileCoverage[] => [{
  file: 'src/Foo.al', statements: [{ id: 0, scope: 'S', line: 12, column: 5, hits }],
}];

suite('hit-count decorations', () => {
  let dm: DecorationManager;
  let calls: DecorationCall[];
  const hitType = () => (dm as any).hitCountDecorationType;

  setup(() => {
    dm = new DecorationManager(__dirname);
    calls = [];
  });
  teardown(() => dm.dispose());

  /** Paints Foo.al with one focused test whose result has this coverage. */
  function paintFocused(coverage: FileCoverage[]): void {
    dm.setTestValues(makeBucket({ id: 't' }, coverage));
    dm.setFocusedTest('t');
    dm.paint(fakeEditor(FILE, calls));
  }

  test('renders ×N on a line whose statement ran more than once', () => {
    paintFocused(ran(10));
    const ranges = lastRanges(calls, hitType());
    assert.strictEqual(ranges.length, 1);
    assert.strictEqual(ranges[0].range.start.line, 11);
    assert.strictEqual(ranges[0].renderOptions.after.contentText.trim(), '×10');
  });

  test('single-execution lines get no ×N (noise control)', () => {
    paintFocused(ran(1));
    assert.deepStrictEqual(lastRanges(calls, hitType()), []);
  });

  test('uncovered statements (hits 0) get no ×N', () => {
    paintFocused(ran(0));
    assert.deepStrictEqual(lastRanges(calls, hitType()), []);
  });

  test('multi-statement line shows the MAX count, never the sum', () => {
    paintFocused([{
      file: 'src/Foo.al',
      statements: [
        { id: 0, scope: 'S', line: 4, column: 5, hits: 3 },
        { id: 1, scope: 'S', line: 4, column: 22, hits: 1 },
      ],
    }]);
    assert.deepStrictEqual(lastTexts(calls, hitType()), ['  ×3']);
  });

  test('lines past the end of the document are skipped', () => {
    paintFocused([{ file: 'src/Foo.al', statements: [{ id: 0, scope: 'S', line: 9999, column: 5, hits: 7 }] }]);
    assert.deepStrictEqual(lastRanges(calls, hitType()), []);
  });

  test('a result with no statement table paints no hit counts', () => {
    paintFocused([{ file: 'src/Foo.al', lines: [{ line: 12, hits: 10 }] }]);
    assert.deepStrictEqual(lastRanges(calls, hitType()), []);
  });

  test('with a focused test the counts come from its own model', () => {
    dm.setTestValues(makeBucket({ id: 'a' }, ran(3)));
    dm.setTestValues(makeBucket({ id: 'b' }, ran(7)));
    dm.setFocusedTest('a');
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastTexts(calls, hitType()), ['  ×3']);
  });

  test('with no focused test the counts come from the newest model that knows the file', () => {
    dm.setTestValues(makeBucket({ id: 'a' }, ran(3)));
    dm.setTestValues(makeBucket({ id: 'b' }, ran(7)));
    // Newest of all, and it does not know Foo.al.
    dm.setTestValues(makeBucket({ id: 'c' }, [{ file: 'src/Other.al', statements: [{ id: 0, scope: 'S', line: 12, column: 1, hits: 99 }] }]));
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastTexts(calls, hitType()), ['  ×7']);
  });

  test('a test that ran again is the newest', () => {
    dm.setTestValues(makeBucket({ id: 'a' }, ran(3)));
    dm.setTestValues(makeBucket({ id: 'b' }, ran(7)));
    dm.setTestValues(makeBucket({ id: 'a' }, ran(9)));
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastTexts(calls, hitType()), ['  ×9']);
  });

  test('a focused test whose model does not know the file falls back to the newest that does', () => {
    dm.setTestValues(makeBucket({ id: 'a' }, ran(3)));
    dm.setTestValues(makeBucket({ id: 'other' }, [{ file: 'src/Other.al', statements: [] }]));
    dm.setFocusedTest('other');
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastTexts(calls, hitType()), ['  ×3']);
  });

  test('none when no model knows the file', () => {
    dm.setTestValues(makeBucket({ id: 'c' }, [{ file: 'src/Other.al', statements: [{ id: 0, scope: 'S', line: 12, column: 1, hits: 99 }] }]));
    dm.paint(fakeEditor(FILE, calls));
    assert.deepStrictEqual(lastRanges(calls, hitType()), []);
  });

  test('showHitCounts=false gates the feature off (clear only, no repaint)', () => {
    const originalGetConfiguration = vscode.workspace.getConfiguration;
    (vscode.workspace as any).getConfiguration = (section?: string) => {
      if (section === 'alchemist') {
        return { get: (key: string, defaultValue: any) => (key === 'showHitCounts' ? false : defaultValue) };
      }
      return originalGetConfiguration(section);
    };
    try {
      paintFocused(ran(10));
      const matches = callsFor(calls, hitType());
      assert.strictEqual(matches.length, 1, 'only the clear');
      assert.strictEqual(matches[0].ranges.length, 0);
    } finally {
      (vscode.workspace as any).getConfiguration = originalGetConfiguration;
    }
  });

  test('showInlineValues=false and showScratchCoverage=false leave the hit counts', () => {
    const originalGetConfiguration = vscode.workspace.getConfiguration;
    (vscode.workspace as any).getConfiguration = () => ({
      get: (key: string, defaultValue: any) => (['showInlineValues', 'showScratchCoverage'].includes(key) ? false : defaultValue),
    });
    try {
      paintFocused(ran(10));
      assert.deepStrictEqual(lastTexts(calls, hitType()), ['  ×10']);
    } finally {
      (vscode.workspace as any).getConfiguration = originalGetConfiguration;
    }
  });

  test('a stepped loop drops the whole-run count of its own lines and keeps the others', () => {
    paintFocused(ran(10));
    assert.strictEqual(lastRanges(calls, hitType()).length, 1, 'sanity check: the whole-run count was painted');
    const step = { captureRecords: [], messageRecords: [], linesExecuted: new Set<number>() };

    dm.applyIterationView(fakeEditor(FILE, calls), step, [], { start: 10, end: 14 });
    assert.deepStrictEqual(lastRanges(calls, hitType()), []);

    dm.applyIterationView(fakeEditor(FILE, calls), step, [], { start: 20, end: 24 });
    assert.strictEqual(lastRanges(calls, hitType()).length, 1);
  });
});
