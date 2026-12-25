import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { IterationStore } from '../../src/iteration/iterationStore';
import { buildCodeLenses } from '../../src/iteration/iterationCodeLensProvider';
import { IterationData } from '../../src/iteration/types';

const WS = '/ws';
const DOC_TEST_AL = path.resolve(WS, 'src/Test.al');

function loopOf(over: Partial<IterationData> = {}): IterationData {
  const iterationCount = over.iterationCount ?? 5;
  return {
    loopId: 'L0', sourceFile: 'src/Test.al', loopLine: 3, loopEndLine: 10,
    parentLoopId: null, parentIteration: null, iterationCount,
    steps: Array.from({ length: iterationCount }, (_, i) => ({
      iteration: i + 1, capturedValues: [{ variableName: 'i', value: String(i + 1) }], messages: [], linesExecuted: [3],
    })),
    ...over,
  };
}

function loaded(...loops: IterationData[]): IterationStore {
  const store = new IterationStore();
  store.load(loops.length ? loops : [loopOf()], WS);
  return store;
}

const commands = (lenses: any[]) => lenses.map(l => l.command);

suite('buildCodeLenses', () => {
  test('All view: previous, the counter that steps in, next, Table', () => {
    const lenses = commands(buildCodeLenses(loaded(), DOC_TEST_AL));
    assert.deepStrictEqual(lenses.map(c => c.title), ['◀', 'All (5)', '▶', 'Table']);
    assert.deepStrictEqual(lenses.map(c => c.command), [
      'alchemist.iterationPrev', 'alchemist.iterationNext', 'alchemist.iterationNext', 'alchemist.iterationTable',
    ]);
    assert.strictEqual(lenses[1].tooltip, 'Step through the iterations, starting at 1');
  });

  test('stepped view: previous, the counter that goes back to All, next, Table', () => {
    const store = loaded();
    store.setIteration('L0', 3);
    const lenses = commands(buildCodeLenses(store, DOC_TEST_AL));
    assert.deepStrictEqual(lenses.map(c => c.title), ['◀', '3 of 5', '▶', 'Table']);
    assert.deepStrictEqual(lenses.map(c => c.command), [
      'alchemist.iterationPrev', 'alchemist.iterationShowAll', 'alchemist.iterationNext', 'alchemist.iterationTable',
    ]);
    assert.strictEqual(lenses[1].tooltip, 'Show all iterations');
  });

  test('every lens says what its click does and carries the loop id', () => {
    for (const lens of commands(buildCodeLenses(loaded(), DOC_TEST_AL))) {
      assert.ok(lens.tooltip, `tooltip of ${lens.title}`);
      assert.deepStrictEqual(lens.arguments, ['L0']);
    }
  });

  test('the lenses sit on the loop line', () => {
    for (const lens of buildCodeLenses(loaded(), DOC_TEST_AL)) {
      assert.strictEqual(lens.range.start.line, 2, 'loopLine 3 is line 2, 0-based');
    }
  });

  test('after an edit the lenses sit where the loop line is now, and a loop whose line was deleted has none', () => {
    const asked: Array<[string, number]> = [];
    const lenses = buildCodeLenses(loaded(), DOC_TEST_AL, (file, line) => { asked.push([file, line]); return line + 2; });
    assert.deepStrictEqual(asked, [[DOC_TEST_AL, 3]]);
    assert.deepStrictEqual(lenses.map(l => l.range.start.line), [4, 4, 4, 4]);
    assert.deepStrictEqual(buildCodeLenses(loaded(), DOC_TEST_AL, () => undefined), []);
  });

  test('no lens with an empty store', () => {
    assert.deepStrictEqual(buildCodeLenses(new IterationStore(), DOC_TEST_AL), []);
  });

  test('no lens for a loop that ran fewer than 2 times', () => {
    assert.deepStrictEqual(buildCodeLenses(loaded(loopOf({ iterationCount: 1 })), DOC_TEST_AL), []);
    assert.deepStrictEqual(buildCodeLenses(loaded(loopOf({ iterationCount: 0 })), DOC_TEST_AL), []);
  });

  test('no lens for a loop that cannot be stepped', () => {
    const store = loaded(loopOf({ iterationCount: 4, steps: [], unsegmentable: 'emptyBody' }));
    assert.deepStrictEqual(buildCodeLenses(store, DOC_TEST_AL), []);
  });

  test('no lens for a loop in another file, even on the same line', () => {
    assert.deepStrictEqual(buildCodeLenses(loaded(), path.resolve(WS, 'src/Other.al')), []);
  });

  test('two files: each gets the lenses of its own loop', () => {
    const store = loaded(
      loopOf({ loopId: 'A', sourceFile: 'src/FileA.al', loopLine: 3 }),
      loopOf({ loopId: 'B', sourceFile: 'src/FileB.al', loopLine: 5 }),
    );
    const a = buildCodeLenses(store, path.resolve(WS, 'src/FileA.al'));
    const b = buildCodeLenses(store, path.resolve(WS, 'src/FileB.al'));
    assert.deepStrictEqual([a.length, b.length], [4, 4]);
    assert.deepStrictEqual(a.map(l => l.command!.arguments![0]), ['A', 'A', 'A', 'A']);
    assert.strictEqual(b[0].range.start.line, 4);
  });

  test('two loops in one file: four lenses each', () => {
    const store = loaded(loopOf(), loopOf({ loopId: 'L1', loopLine: 5, loopEndLine: 7, parentLoopId: 'L0', parentIteration: 1 }));
    assert.strictEqual(buildCodeLenses(store, DOC_TEST_AL).length, 8);
  });

  test('an inner loop that ran once per outer iteration gets four lenses, for the run of the outer loop\'s current iteration', () => {
    const inner = (n: number) => loopOf({ loopId: `in${n}`, loopLine: 5, loopEndLine: 7, parentLoopId: 'L0', parentIteration: n, iterationCount: 2 });
    const store = loaded(loopOf(), inner(1), inner(2), inner(3));
    const innerLenses = () => buildCodeLenses(store, DOC_TEST_AL).filter(l => l.range.start.line === 4);
    assert.deepStrictEqual(innerLenses().map(l => l.command!.arguments![0]), ['in1', 'in1', 'in1', 'in1']);
    store.setIteration('L0', 3);
    assert.deepStrictEqual(innerLenses().map(l => l.command!.arguments![0]), ['in3', 'in3', 'in3', 'in3']);
    assert.strictEqual(buildCodeLenses(store, DOC_TEST_AL).length, 8);
    store.setIteration('L0', 4);
    assert.deepStrictEqual(innerLenses(), [], 'outer iteration 4 did not reach the inner loop');
  });

  test('the counter of an inner loop says which outer iteration its run is of', () => {
    const store = loaded(loopOf(), loopOf({ loopId: 'in2', loopLine: 5, loopEndLine: 7, parentLoopId: 'L0', parentIteration: 2 }));
    const counter = () => buildCodeLenses(store, DOC_TEST_AL).filter(l => l.range.start.line === 4)[1].command!;
    assert.strictEqual(counter().tooltip, 'Step through the iterations, starting at 1. This run of the loop is of iteration 2 of the loop around it.');
    store.setIteration('in2', 1);
    assert.strictEqual(counter().tooltip, 'Show all iterations. This run of the loop is of iteration 2 of the loop around it.');
  });

  test('the lens module names no first or last command and paints no ghost text', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../src/iteration/iterationCodeLensProvider.ts'), 'utf8');
    assert.ok(!/iterationFirst|iterationLast|setDecorations/.test(source));
  });
});
