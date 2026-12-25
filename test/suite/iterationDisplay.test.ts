import * as assert from 'assert';
import { IterationStore } from '../../src/iteration/iterationStore';
import { IterationData, IterationStep } from '../../src/iteration/types';
import * as path from 'path';
import * as sinon from 'sinon';
import { DecorationManager } from '../../src/editor/decorations';
import {
  WS, FILE, DecorationCall, fakeEditor, lastRanges, lastTexts, capture, coverageOf, makeBucket, scratchResult,
} from '../helpers/decorationFakes';

/**
 * Test fixture based on real AL.Runner output for:
 *
 *   codeunit 69000 "Name Meth"
 *   {
 *       Subtype = Test;
 *       [Test]
 *       procedure DoMethodName()
 *       var
 *           i: Integer;
 *           myText: Text[20];
 *       begin
 *           for i := 1 to 10 do                    // line 10
 *               myText := myText + Format(i);      // line 11
 *       end;
 *   }
 */
function makeRealLoopData(): IterationData[] {
  return [{
    loopId: 'L0',
    sourceFile: 'src/Test.al',
    loopLine: 10,
    loopEndLine: 11,
    parentLoopId: null,
    parentIteration: null,
    iterationCount: 10,
    steps: [
      { iteration: 1, capturedValues: [{ variableName: 'myText', value: '1' }], messages: [], linesExecuted: [10, 11] },
      { iteration: 2, capturedValues: [{ variableName: 'myText', value: '12' }], messages: [], linesExecuted: [10, 11] },
      { iteration: 3, capturedValues: [{ variableName: 'myText', value: '123' }], messages: [], linesExecuted: [10, 11] },
      { iteration: 4, capturedValues: [{ variableName: 'myText', value: '1234' }], messages: [], linesExecuted: [10, 11] },
      { iteration: 5, capturedValues: [{ variableName: 'myText', value: '12345' }], messages: [], linesExecuted: [10, 11] },
      { iteration: 6, capturedValues: [{ variableName: 'myText', value: '123456' }], messages: [], linesExecuted: [10, 11] },
      { iteration: 7, capturedValues: [{ variableName: 'myText', value: '1234567' }], messages: [], linesExecuted: [10, 11] },
      { iteration: 8, capturedValues: [{ variableName: 'myText', value: '12345678' }], messages: [], linesExecuted: [10, 11] },
      { iteration: 9, capturedValues: [{ variableName: 'myText', value: '123456789' }], messages: [], linesExecuted: [10, 11] },
      { iteration: 10, capturedValues: [{ variableName: 'myText', value: '12345678910' }], messages: [], linesExecuted: [10, 11] },
    ],
  }];
}

suite('Iteration Display — per-iteration values', () => {
  test('stepping to iteration 7 returns myText = 1234567', () => {
    const store = new IterationStore();
    store.load(makeRealLoopData(), '/ws');
    const step = store.setIteration('L0', 7)!;
    assert.strictEqual(step.capturedValues.get('myText'), '1234567');
  });

  test('stepping to iteration 1 returns myText = 1', () => {
    const store = new IterationStore();
    store.load(makeRealLoopData(), '/ws');
    const step = store.setIteration('L0', 1)!;
    assert.strictEqual(step.capturedValues.get('myText'), '1');
  });

  test('stepping to iteration 10 returns myText = 12345678910', () => {
    const store = new IterationStore();
    store.load(makeRealLoopData(), '/ws');
    const step = store.setIteration('L0', 10)!;
    assert.strictEqual(step.capturedValues.get('myText'), '12345678910');
  });

  test('changed values: iteration 2 shows myText changed', () => {
    const store = new IterationStore();
    store.load(makeRealLoopData(), '/ws');
    const changed = store.getChangedValues('L0', 2);
    assert.ok(changed.includes('myText'), 'myText should be marked as changed');
  });

  test('linesExecuted includes loop body lines for every iteration', () => {
    const store = new IterationStore();
    store.load(makeRealLoopData(), '/ws');
    for (let i = 1; i <= 10; i++) {
      const step = store.getStep('L0', i);
      assert.ok(step.linesExecuted.has(10), `iteration ${i} should have line 10 executed`);
      assert.ok(step.linesExecuted.has(11), `iteration ${i} should have line 11 executed`);
    }
  });
});

suite('Iteration Display — hover should use iteration data', () => {
  test('when stepping, getStep provides per-iteration value for hover', () => {
    const store = new IterationStore();
    store.load(makeRealLoopData(), '/ws');

    // Simulate stepping to iteration 3
    store.setIteration('L0', 3);
    const currentIter = store.getCurrentIteration('L0');
    const step = store.getStep('L0', currentIter);

    // Hover for 'myText' should show iteration 3's value, not aggregate
    assert.strictEqual(step.capturedValues.get('myText'), '123');
  });

  test('when showing all, no per-iteration data — hover uses aggregate', () => {
    const store = new IterationStore();
    store.load(makeRealLoopData(), '/ws');
    store.showAll('L0');

    assert.strictEqual(store.isShowingAll('L0'), true);
    // In show-all mode, hover falls back to aggregate capturedValues from ExecutionResult
  });
});

suite('Iteration Display — coverage per iteration', () => {
  test('per-iteration linesExecuted used for coverage when stepping', () => {
    const store = new IterationStore();
    store.load(makeRealLoopData(), '/ws');
    const step = store.setIteration('L0', 5)!;

    // Lines in the loop body should show as executed
    assert.ok(step.linesExecuted.has(10));
    assert.ok(step.linesExecuted.has(11));

    // Lines outside the loop should NOT be in linesExecuted
    assert.ok(!step.linesExecuted.has(1));
    assert.ok(!step.linesExecuted.has(9));
    assert.ok(!step.linesExecuted.has(12));
  });
});

type StepView = Pick<IterationStep, 'captureRecords' | 'messageRecords' | 'linesExecuted'>;

/** One iteration: values and messages by statement of scope S, and the lines it ran. */
function stepOf(values: Array<[string, string, number?]>, messages: Array<[string, number?]> = [], lines: number[] = []): StepView {
  return {
    captureRecords: values.map(([variableName, value, statementId]) => ({ variableName, value, scopeName: 'S', statementId })),
    messageRecords: messages.map(([text, statementId]) => ({ text, scopeName: 'S', statementId })),
    linesExecuted: new Set(lines),
  };
}

suite('DecorationManager.applyIterationView', () => {
  // Line 3: before the loop. Loop on lines 5 to 9. Line 7 holds two statements. Line 12: after the loop.
  const statements = [
    { id: 0, scope: 'S', line: 3, column: 5, hits: 1 },
    { id: 1, scope: 'S', line: 6, column: 5, hits: 3 },
    { id: 2, scope: 'S', line: 7, column: 5, hits: 3 },
    { id: 3, scope: 'S', line: 7, column: 20, hits: 3 },
    { id: 4, scope: 'S', line: 8, column: 5, hits: 3 },
    { id: 5, scope: 'S', line: 9, column: 5, hits: 0 },
    { id: 6, scope: 'S', line: 12, column: 5, hits: 1 },
  ];
  const LOOP = { start: 5, end: 9 };
  const SCRATCH = path.join(WS, 'scratch1', 'scratch1.al');
  const captures = (file: string) => [
    capture('x', '1', 0, 'S', file),
    capture('total', '1', 1, 'S', file), capture('total', '3', 1, 'S', file), capture('total', '6', 1, 'S', file),
    capture('a', '1', 2, 'S', file), capture('b', '2', 3, 'S', file),
    capture('done', 'yes', 6, 'S', file),
  ];
  let dm: DecorationManager;
  let calls: DecorationCall[];
  let clock: sinon.SinonFakeTimers;

  const type = (name: string) => (dm as any)[`${name}DecorationType`];
  /** The texts of a decoration type by 0-based line. */
  const textsAt = (name: string, line: number) => lastRanges(calls, type(name))
    .filter(r => r.range.start.line === line).map(r => r.renderOptions.after.contentText.trim());
  const linesOf = (name: string) => lastRanges(calls, type(name)).map(r => r.range.start.line as number).sort((a, b) => a - b);

  /** A focused test that reached FILE. */
  function focusTest(): any {
    dm.setTestValues(makeBucket({ id: 'a', captures: captures(FILE) }, coverageOf(statements)));
    dm.setFocusedTest('a');
    return fakeEditor(FILE, calls);
  }

  /** A scratch run of SCRATCH, with one message before the loop and three in it. */
  function scratchRun(): any {
    dm.setScratchResult(scratchResult({
      capturedValues: captures('scratch1.al'),
      coverageV2: coverageOf(statements, 'scratch1.al'),
      coverage: [{ className: '', lineRate: 1, filename: 'scratch1.al', lines: [3, 6, 7, 8, 9, 12].map(number => ({ number, hits: number === 9 ? 0 : 1 })) }],
      structuredMessages: [
        { text: 'before', scopeName: 'S', statementId: 0 },
        { text: 'm1', scopeName: 'S', statementId: 4 }, { text: 'm2', scopeName: 'S', statementId: 4 },
      ],
    }), SCRATCH, path.dirname(SCRATCH));
    return fakeEditor(SCRATCH, calls);
  }

  setup(() => {
    clock = sinon.useFakeTimers();
    dm = new DecorationManager(__dirname);
    calls = [];
  });
  teardown(() => {
    dm.dispose();
    clock.restore();
  });

  test('a `total += i` line gets the value of the iteration, placed by its statement', () => {
    dm.applyIterationView(focusTest(), stepOf([['total', '3', 1]]), [], LOOP);
    assert.deepStrictEqual(textsAt('capturedValue', 5), ['total = 3']);
  });

  test('two assignments on one line both show', () => {
    dm.applyIterationView(focusTest(), stepOf([['a', '10', 2], ['b', '20', 3]]), [], LOOP);
    assert.deepStrictEqual(textsAt('capturedValue', 6), ['a = 10', 'b = 20']);
  });

  test('a value whose statement the index does not know, or that has no statement, is not painted', () => {
    dm.applyIterationView(focusTest(), stepOf([['ghost', '9', 99], ['bare', '8']]), [], LOOP);
    const texts = lastTexts(calls, type('capturedValue')).join('|');
    assert.ok(!texts.includes('ghost') && !texts.includes('bare'), texts);
  });

  test('a value of the iteration whose statement is outside the loop is not painted there', () => {
    dm.applyIterationView(focusTest(), stepOf([['x', 'from the step', 0]]), [], LOOP);
    assert.deepStrictEqual(textsAt('capturedValue', 2), ['x = 1']);
  });

  test('lines outside the loop keep their All-view values, lines inside lose them', () => {
    dm.applyIterationView(focusTest(), stepOf([['total', '3', 1]]), [], LOOP);
    assert.deepStrictEqual(textsAt('capturedValue', 2), ['x = 1']);
    assert.deepStrictEqual(textsAt('capturedValue', 11), ['done = yes']);
    assert.deepStrictEqual(textsAt('capturedValue', 5), ['total = 3'], 'not the series of the whole run');
    assert.deepStrictEqual(textsAt('capturedValue', 6), [], 'this iteration captured nothing on line 7');
  });

  test('hit counts stay outside the loop only', () => {
    dm.setTestValues(makeBucket({ id: 'a' }, coverageOf([
      { id: 0, scope: 'S', line: 3, column: 1, hits: 4 }, { id: 1, scope: 'S', line: 6, column: 1, hits: 30 },
    ])));
    dm.setFocusedTest('a');
    dm.applyIterationView(fakeEditor(FILE, calls), stepOf([]), [], LOOP);
    assert.deepStrictEqual(linesOf('hitCount'), [2]);
  });

  test('the source text decides nothing: `x := 1` and `Message(` lines with no capture stay empty', () => {
    const editor = focusTest();
    const lineAt = editor.document.lineAt;
    editor.document.lineAt = (i: number) => ({ ...lineAt(i), text: "    x := 1; Message('hi');" });
    dm.applyIterationView(editor, stepOf([['x', '5']], [['hi']]), ['x'], LOOP);
    assert.deepStrictEqual(linesOf('capturedValue'), [2, 11], 'only the All-view values outside the loop');
    assert.deepStrictEqual(lastRanges(calls, type('changedValueFlash')), []);
    assert.deepStrictEqual(lastRanges(calls, type('message')), []);
  });

  test('changed values flash for 600 ms, then settle', () => {
    dm.applyIterationView(focusTest(), stepOf([['Total', '3', 1], ['a', '10', 2]]), ['total'], LOOP);
    assert.deepStrictEqual(textsAt('changedValueFlash', 5), ['Total = 3'], 'matched whatever its case');
    assert.deepStrictEqual(textsAt('capturedValue', 5), []);
    assert.deepStrictEqual(textsAt('capturedValue', 6), ['a = 10'], 'an unchanged value does not flash');

    clock.tick(599);
    assert.deepStrictEqual(textsAt('changedValueFlash', 5), ['Total = 3']);
    clock.tick(1);
    assert.deepStrictEqual(lastRanges(calls, type('changedValueFlash')), []);
    assert.deepStrictEqual(textsAt('capturedValue', 5), ['Total = 3']);
    assert.deepStrictEqual(textsAt('capturedValue', 2), ['x = 1'], 'the rest is still there');
  });

  test('a repaint before the flash ends cancels it', () => {
    const editor = focusTest();
    dm.applyIterationView(editor, stepOf([['total', '3', 1]]), ['total'], LOOP);
    dm.paint(editor);
    const painted = calls.length;
    clock.tick(600);
    assert.strictEqual(calls.length, painted, 'the old flash paints nothing over the new view');
    assert.deepStrictEqual(textsAt('capturedValue', 5), ['total = 6  (last of 3)']);
  });

  test('each editor settles its own flash', () => {
    const first = focusTest();
    const second = fakeEditor(FILE, []);
    const seen: DecorationCall[] = [];
    second.setDecorations = (t: any, ranges: any[]) => { seen.push({ type: t, ranges }); };
    dm.applyIterationView(first, stepOf([['total', '3', 1]]), ['total'], LOOP);
    dm.applyIterationView(second, stepOf([['total', '3', 1]]), ['total'], LOOP);
    clock.tick(600);
    assert.deepStrictEqual(lastRanges(calls, type('changedValueFlash')), []);
    assert.deepStrictEqual(lastRanges(seen, type('changedValueFlash')), []);
  });

  test('a message is placed on the line of its statement, not on the first line that calls Message', () => {
    const editor = scratchRun();
    const lineAt = editor.document.lineAt;
    editor.document.lineAt = (i: number) => ({ ...lineAt(i), text: i === 5 ? "Message('first call');" : '' });
    dm.applyIterationView(editor, stepOf([], [['m2', 4]]), [], LOOP);
    assert.deepStrictEqual(textsAt('message', 7), ['→ m2']);
    assert.deepStrictEqual(textsAt('message', 5), []);
  });

  test('with two Message calls and one message in the iteration only its line shows it', () => {
    dm.applyIterationView(scratchRun(), stepOf([], [['only the second', 5]]), [], LOOP);
    assert.deepStrictEqual(textsAt('message', 8), ['→ only the second']);
    assert.deepStrictEqual(textsAt('message', 7), [], 'the first call said nothing in this iteration');
  });

  test('a message outside the loop stays, and one the iteration cannot place is not shown', () => {
    dm.applyIterationView(scratchRun(), stepOf([], [['no statement'], ['unknown statement', 99]]), [], LOOP);
    assert.deepStrictEqual(linesOf('message'), [2]);
    assert.deepStrictEqual(textsAt('message', 2), ['→ before']);
  });

  test('stepping a scratch loop marks and dims by what the iteration ran, inside the loop only', () => {
    dm.applyIterationView(scratchRun(), stepOf([], [], [6, 9]), [], LOOP);
    // Outside the loop the run decides: lines 3 and 12 ran. Inside: this iteration ran 6 and 9, not 7 and 8.
    assert.deepStrictEqual(linesOf('covered'), [2, 5, 8, 11]);
    assert.deepStrictEqual(linesOf('uncovered'), [6, 7]);
    assert.deepStrictEqual(linesOf('dimmed'), [6, 7]);
  });

  test('stepping the loop of a focused test sets no gutter and no dimming', () => {
    dm.applyIterationView(focusTest(), stepOf([['total', '3', 1]], [], [6]), [], LOOP);
    for (const name of ['covered', 'uncovered', 'dimmed']) {
      assert.deepStrictEqual(lastRanges(calls, type(name)), [], name);
    }
  });

  test('a file with no values paints nothing and does not throw', () => {
    dm.applyIterationView(fakeEditor(FILE, calls), stepOf([['total', '3', 1]], [['m', 4]], [6]), ['total'], LOOP);
    assert.ok(calls.every(c => c.ranges.length === 0));
  });
});
