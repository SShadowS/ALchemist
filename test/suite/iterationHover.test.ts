import * as assert from 'assert';
import * as path from 'path';
import { IterationStore } from '../../src/iteration/iterationStore';
import { IterationData } from '../../src/iteration/types';
import { DecorationManager } from '../../src/editor/decorations';
import { CoverageHoverProvider } from '../../src/editor/hoverProvider';
import { WS, FILE, capture, coverageOf, makeBucket } from '../helpers/decorationFakes';

const OTHER = path.join(WS, 'src', 'Other.al');

/** Foo.al: a loop on lines 10 to 12. Line 11 holds statements 1 and 2, line 12 statement 3. */
function loopOf(over: Partial<IterationData> = {}): IterationData {
  const step = (iteration: number, i: string, total: string) => ({
    iteration,
    capturedValues: [
      { variableName: 'i', value: i, scopeName: 'S', statementId: 1 },
      { variableName: 'total', value: total, scopeName: 'S', statementId: 2 },
      { variableName: 'last', value: 'same', scopeName: 'S', statementId: 3 },
    ],
    messages: [`msg${iteration}`],
    linesExecuted: [10, 11, 12],
  });
  return {
    loopId: 'L0', sourceFile: 'src/Foo.al', loopLine: 10, loopEndLine: 12,
    parentLoopId: null, parentIteration: null, iterationCount: 3,
    steps: [step(1, '1', '1'), step(2, '2', '3'), step(3, '3', '6')],
    ...over,
  };
}

suite('CoverageHoverProvider: a stepped loop', () => {
  const coverage = [
    ...coverageOf([
      { id: 0, scope: 'S', line: 4, column: 5, hits: 1 },
      { id: 1, scope: 'S', line: 11, column: 5, hits: 3 },
      { id: 2, scope: 'S', line: 11, column: 20, hits: 3 },
      { id: 3, scope: 'S', line: 12, column: 5, hits: 3 },
    ]),
    ...coverageOf([{ id: 9, scope: 'S', line: 11, column: 5, hits: 1 }], 'src/Other.al'),
  ];
  let dm: DecorationManager;
  let store: IterationStore;

  setup(() => {
    dm = new DecorationManager(__dirname);
    dm.setTestValues(makeBucket({
      id: 'a', label: 'TestLoop',
      captures: [
        capture('before', '0', 0),
        capture('i', '1', 1), capture('i', '2', 1), capture('i', '3', 1),
        capture('elsewhere', '7', 9, 'S', OTHER),
      ],
    }, coverage));
    dm.setFocusedTest('a');
    store = new IterationStore();
    store.load([loopOf()], WS);
  });
  teardown(() => dm.dispose());

  /** The hover on a 1-based line of a file. */
  function hover(line: number, file = FILE): any {
    const document: any = { uri: { fsPath: file }, getWordRangeAtPosition: () => undefined, getText: () => '' };
    return new CoverageHoverProvider(dm, store).provideHover(document, { line: line - 1, character: 0 } as any);
  }
  const text = (line: number, file = FILE): string | undefined => hover(line, file)?.contents?.[0]?.value;

  test('after an edit that added a line above the loop, the hover is on the line the statement is on now', () => {
    store.setIteration('L0', 2);
    dm.markStale(FILE, [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: '\n' }]);
    assert.ok(text(12)!.includes('i = 2  (was 1)'), text(12));
    assert.ok(text(13)!.includes('last = same'), 'the last line of the loop moved too');
    assert.ok(!text(11)?.includes('i = 2'), 'not on the line it was on in the run');
  });

  test('lists the values of that iteration for the statements on the hovered line, with what they were', () => {
    store.setIteration('L0', 2);
    const t = text(11)!;
    assert.ok(t.includes('**Iteration 2 of 3**'), t);
    assert.ok(t.includes('i = 2  (was 1)'), t);
    assert.ok(t.includes('total = 3  (was 1)'), t);
    assert.ok(!t.includes('last'), 'a value of another line is not listed');
    assert.ok(!t.includes('i = 3'), 'a value of another iteration is not listed');
  });

  test('a value that did not change has no `was`', () => {
    store.setIteration('L0', 2);
    const t = text(12)!;
    assert.ok(t.includes('last = same'), t);
    assert.ok(!t.includes('(was'), t);
  });

  test('the first iteration has no `was`', () => {
    store.setIteration('L0', 1);
    const t = text(11)!;
    assert.ok(t.includes('i = 1') && !t.includes('(was'), t);
  });

  test('a line of the stepped loop with no value in that iteration gives no hover', () => {
    store.setIteration('L0', 2);
    assert.strictEqual(hover(10), undefined);
  });

  test('another file with a loop-range line of the same number gets nothing from this loop', () => {
    store.setIteration('L0', 2);
    const t = text(11, OTHER)!;
    assert.ok(t.includes('elsewhere = 7'), t);
    assert.ok(!t.includes('Iteration'), t);
    assert.strictEqual(hover(12, OTHER), undefined);
  });

  test('a line outside the stepped loop shows the values of the focused test, not the iteration', () => {
    store.setIteration('L0', 2);
    const t = text(4)!;
    assert.ok(t.includes('before = 0') && t.includes('TestLoop'), t);
    assert.ok(!t.includes('Iteration'), t);
  });

  test('in the All view the loop shows the series of the focused test', () => {
    const t = text(11)!;
    assert.ok(t.includes('i = 1') && t.includes('i = 3') && !t.includes('Iteration'), t);
    assert.strictEqual(hover(10), undefined, 'the loop line itself has no navigation hover');
  });

  /** An inner loop on line 11, once per outer iteration, with values that name the outer iteration. */
  const withInner = () => store.load([loopOf(), ...[1, 2, 3].map(outer => loopOf({
    loopId: `inner${outer}`, loopLine: 11, loopEndLine: 11, parentLoopId: 'L0', parentIteration: outer, iterationCount: 2,
    steps: [1, 2].map(iteration => ({
      iteration, capturedValues: [{ variableName: 'j', value: `j${outer}.${iteration}`, scopeName: 'S', statementId: 1 }],
      messages: [], linesExecuted: [11],
    })),
  }))], WS);

  test('of an outer and an inner loop the one stepped last decides, as it does for the inline text', () => {
    withInner();
    store.setIteration('L0', 3);
    store.setIteration('inner3', 2);
    const t = text(11)!;
    assert.ok(t.includes('**Iteration 2 of 2**') && t.includes('j = j3.2  (was j3.1)'), t);
    store.setIteration('L0', 3);
    assert.ok(text(11)!.includes('**Iteration 3 of 3**'), text(11));
  });

  test('a stepped run of the inner loop does not count once the outer loop is on another iteration', () => {
    withInner();
    store.setIteration('inner1', 2);
    store.setIteration('L0', 2);
    store.setIteration('inner2', 1);
    assert.ok(text(11)!.includes('j = j2.1'), text(11));
    store.showAll('inner2');
    assert.ok(text(11)!.includes('**Iteration 2 of 3**'), 'the outer loop, not the run of iteration 1');
  });

  test('a line of the outer loop outside the inner loop that was stepped last shows the All view, as the editor does', () => {
    withInner();
    store.setIteration('L0', 2);
    store.setIteration('inner2', 1);
    assert.ok(!text(12)?.includes('Iteration'), text(12));
  });

  test('with no statement table for the file there is no iteration hover', () => {
    dm.setFocusedTest(undefined);
    store.setIteration('L0', 2);
    assert.strictEqual(hover(11), undefined);
  });

  test('no hover carries a command link', () => {
    const all = [hover(11), hover(4)];
    store.setIteration('L0', 2);
    all.push(hover(11), hover(12), hover(4));
    for (const h of all) {
      const md = h.contents[0];
      assert.ok(!/command:/.test(md.value), md.value);
      assert.ok(!md.isTrusted, 'nothing to trust');
    }
  });
});
