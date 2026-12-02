import * as assert from 'assert';
import { DecorationManager } from '../../src/editor/decorations';
import { CapturedValue } from '../../src/runner/outputParser';
import { FileCoverage } from '../../src/execution/protocolV2Types';
import { FILE, DecorationCall, fakeEditor, lastRanges, capture, makeBucket } from '../helpers/decorationFakes';

/** The captured-value ranges paint() leaves in Foo.al for one focused test. */
function paintedRanges(captures: CapturedValue[], coverage: FileCoverage[]): any[] {
  const calls: DecorationCall[] = [];
  const dm = new DecorationManager(__dirname);
  dm.setTestValues(makeBucket({ id: 't', captures }, coverage));
  dm.setFocusedTest('t');
  dm.paint(fakeEditor(FILE, calls));
  const ranges = lastRanges(calls, (dm as any).capturedValueDecorationType);
  dm.dispose();
  return ranges;
}

suite('capture placement via statement table', () => {
  test('two statements on ONE line place their captures on that line', () => {
    const ranges = paintedRanges(
      [capture('a', '1', 0, 'DoWork'), capture('b', '2', 1, 'DoWork')],
      [{
        file: 'src/Foo.al',
        statements: [
          { id: 0, scope: 'DoWork', line: 12, column: 5, endLine: 12, endColumn: 20, hits: 1 },
          { id: 1, scope: 'DoWork', line: 12, column: 22, endLine: 12, endColumn: 40, hits: 1 },
        ],
      }],
    );
    assert.strictEqual(ranges.length, 2, 'both captures should be placed');
    // Line 12 is 1-based; the editor range is 0-based line 11.
    assert.ok(ranges.every(r => r.range.start.line === 11), 'both belong on editor line 11');
  });

  test('placement follows the table, not covered-line ordering', () => {
    // statementId 0 lives on line 30, statementId 1 on line 8.
    const ranges = paintedRanges(
      [capture('late', 'L', 0, 'DoWork')],
      [{
        file: 'src/Foo.al',
        statements: [
          { id: 0, scope: 'DoWork', line: 30, column: 5, hits: 1 },
          { id: 1, scope: 'DoWork', line: 8, column: 5, hits: 1 },
        ],
      }],
    );
    assert.strictEqual(ranges.length, 1);
    assert.strictEqual(ranges[0].range.start.line, 29, 'statement 0 is on 1-based line 30');
  });

  test('capture whose (scope, id) is absent from the table is skipped, not guessed', () => {
    const ranges = paintedRanges(
      [capture('x', '1', 0, 'GhostScope')],
      [{ file: 'src/Foo.al', statements: [{ id: 0, scope: 'DoWork', line: 12, column: 5, hits: 1 }] }],
    );
    assert.strictEqual(ranges.length, 0);
  });

  test('scope casing difference still places the capture', () => {
    const ranges = paintedRanges(
      [capture('x', '1', 0, 'DoWork')],
      [{ file: 'src/Foo.al', statements: [{ id: 0, scope: 'dowork', line: 12, column: 5, hits: 1 }] }],
    );
    assert.strictEqual(ranges.length, 1);
  });

  test('no statement table for the file: nothing is placed', () => {
    const ranges = paintedRanges([capture('x', '1', 0, 'DoWork')], [{ file: 'src/Foo.al' }]);
    assert.strictEqual(ranges.length, 0, 'no guessed placement without a table');
  });

  test('a statement past the end of the document is skipped', () => {
    const ranges = paintedRanges(
      [capture('x', '1', 0, 'DoWork')],
      [{ file: 'src/Foo.al', statements: [{ id: 0, scope: 'DoWork', line: 9999, column: 5, hits: 1 }] }],
    );
    assert.strictEqual(ranges.length, 0);
  });
});
