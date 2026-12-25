import * as assert from 'assert';
import * as path from 'path';
import { IterationStore } from '../../src/iteration/iterationStore';
import { IterationData } from '../../src/iteration/types';
import { DecorationManager } from '../../src/editor/decorations';
import { CoverageHoverProvider } from '../../src/editor/hoverProvider';
import { WS, FILE, capture, coverageOf, makeBucket, scratchResult } from '../helpers/decorationFakes';

suite('HoverProvider — iteration-aware', () => {
  function makeLoopData(): IterationData[] {
    return [{
      loopId: 'L0', sourceFile: 'src/Test.al', loopLine: 10, loopEndLine: 11,
      parentLoopId: null, parentIteration: null, iterationCount: 5,
      steps: [
        { iteration: 1, capturedValues: [{ variableName: 'myText', value: '1' }], messages: [], linesExecuted: [10, 11] },
        { iteration: 2, capturedValues: [{ variableName: 'myText', value: '12' }], messages: [], linesExecuted: [10, 11] },
        { iteration: 3, capturedValues: [{ variableName: 'myText', value: '123' }], messages: [], linesExecuted: [10, 11] },
        { iteration: 4, capturedValues: [{ variableName: 'myText', value: '1234' }], messages: [], linesExecuted: [10, 11] },
        { iteration: 5, capturedValues: [{ variableName: 'myText', value: '12345' }], messages: [], linesExecuted: [10, 11] },
      ],
    }];
  }

  test('when stepping, store provides per-iteration value (not aggregate)', () => {
    const store = new IterationStore();
    store.load(makeLoopData(), '/ws');
    store.setIteration('L0', 3);

    // Hover should use store's per-iteration value
    const step = store.getStep('L0', store.getCurrentIteration('L0'));
    assert.strictEqual(step.capturedValues.get('myText'), '123');
    // NOT '12345' (the aggregate last value)
  });

  test('when stepping, linesExecuted shows coverage for current iteration', () => {
    const store = new IterationStore();
    store.load(makeLoopData(), '/ws');
    store.setIteration('L0', 2);

    const step = store.getStep('L0', store.getCurrentIteration('L0'));
    assert.ok(step.linesExecuted.has(10), 'loop line should be covered');
    assert.ok(step.linesExecuted.has(11), 'body line should be covered');
    assert.ok(!step.linesExecuted.has(9), 'line before loop should not be covered');
  });

  test('when showing all, iteration store reports show-all mode', () => {
    const store = new IterationStore();
    store.load(makeLoopData(), '/ws');
    store.showAll('L0');

    assert.ok(store.isShowingAll('L0'));
  });

  test('stepping through iterations gives correct sequence of values', () => {
    const store = new IterationStore();
    store.load(makeLoopData(), '/ws');

    const expected = ['1', '12', '123', '1234', '12345'];
    for (let i = 1; i <= 5; i++) {
      const step = store.setIteration('L0', i)!;
      assert.strictEqual(step.capturedValues.get('myText'), expected[i - 1],
        `iteration ${i} should have myText = ${expected[i - 1]}`);
    }
  });
});

suite('CoverageHoverProvider: values of the focused test on the hovered line', () => {
  const OTHER = path.join(WS, 'src', 'Other.al');
  // Foo.al: statement 0 on line 4, statements 1 and 2 on line 9. Other.al: statement 3 on line 4.
  const coverage = [
    ...coverageOf([
      { id: 0, scope: 'S', line: 4, column: 5, hits: 3 },
      { id: 1, scope: 'S', line: 9, column: 5, hits: 1 },
      { id: 2, scope: 'S', line: 9, column: 20, hits: 1 },
      { id: 5, scope: 'S', line: 20, column: 5, hits: 1 },
    ]),
    ...coverageOf([{ id: 3, scope: 'S', line: 4, column: 5, hits: 1 }], 'src/Other.al'),
  ];
  let dm: DecorationManager;

  setup(() => {
    dm = new DecorationManager(__dirname);
    dm.setTestValues(makeBucket({
      id: 'a', label: 'TestPostInvoice',
      captures: [
        capture('i', '1', 0), capture('i', '2', 0), capture('i', '3', 0),
        capture('i', 'line nine', 1), capture('total', '6', 2),
        capture('i', 'other file', 3, 'S', OTHER),
      ],
    }, coverage));
    dm.setTestValues(makeBucket({ id: 'b', label: 'TestB', captures: [capture('i', 'from B', 0)] }, coverage));
    dm.setFocusedTest('a');
  });
  teardown(() => dm.dispose());

  /** The hover text on a 1-based line of a file, with the cursor on `word`. */
  function hoverText(line: number, word: string, file = FILE): string | undefined {
    const document: any = {
      uri: { fsPath: file },
      getWordRangeAtPosition: () => (word ? {} : undefined),
      getText: () => word,
    };
    const hover: any = new CoverageHoverProvider(dm).provideHover(document, { line: line - 1, character: 0 } as any);
    return hover?.contents?.[0]?.value;
  }

  test('hovering a variable lists only the captures whose statement is on that line of that file', () => {
    const text = hoverText(4, 'i')!;
    assert.ok(text.includes('i = 1') && text.includes('i = 2') && text.includes('i = 3'), text);
    assert.ok(!text.includes('line nine'), 'same name on another line is not listed');
    assert.ok(!text.includes('other file'), 'same name in another file is not listed');
    assert.ok(!text.includes('from B'), 'another test is not listed');
  });

  test('the same line of another file shows that file own captures', () => {
    const text = hoverText(4, 'i', OTHER)!;
    assert.ok(text.includes('i = other file'), text);
    assert.ok(!text.includes('i = 1'), text);
  });

  test('the header carries the label of the test', () => {
    assert.ok(hoverText(4, 'i')!.includes('TestPostInvoice'));
  });

  test('each capture is listed once', () => {
    const text = hoverText(4, 'i')!;
    for (const v of ['i = 1', 'i = 2', 'i = 3']) {
      assert.strictEqual(text.split(v).length - 1, 1, `${v} in: ${text}`);
    }
  });

  test('a single value is listed without a count', () => {
    const text = hoverText(9, 'total')!;
    assert.ok(text.includes('total = 6'), text);
    assert.ok(!/\d+ values/.test(text), text);
  });

  test('narrowed to the hovered word when it names a capture of the line, whatever its case', () => {
    const text = hoverText(9, 'TOTAL')!;
    assert.ok(text.includes('total = 6'), text);
    assert.ok(!text.includes('line nine'), text);
  });

  test('a word that names no capture of the line lists every capture of the line', () => {
    for (const word of ['begin', '']) {
      const text = hoverText(9, word)!;
      assert.ok(text.includes('i = line nine') && text.includes('total = 6'), text);
    }
  });

  test('a covered line with no capture gives no hover', () => {
    assert.strictEqual(hoverText(20, 'i'), undefined);
  });

  test('a line with no statement gives no hover', () => {
    assert.strictEqual(hoverText(30, 'i'), undefined);
  });

  test('a file the model does not know gives no hover', () => {
    assert.strictEqual(hoverText(4, 'i', path.join(WS, 'src', 'Unknown.al')), undefined);
  });

  test('there is no Statement Coverage section', () => {
    assert.ok(!hoverText(4, 'i')!.includes('Statement Coverage'));
  });

  test('with no focused test there is no hover', () => {
    dm.setFocusedTest(undefined);
    assert.strictEqual(hoverText(4, 'i'), undefined);
  });

  test('the focused test decides whose values are listed', () => {
    dm.setFocusedTest('b');
    const text = hoverText(4, 'i')!;
    assert.ok(text.includes('i = from B') && text.includes('TestB'), text);
    assert.ok(!text.includes('i = 1'), text);
  });

  test('a long series is capped at 50 and says so', () => {
    dm.setTestValues(makeBucket({
      id: 'loop', label: 'Loop', captures: Array.from({ length: 60 }, (_, n) => capture('i', `v${n + 1};`, 0)),
    }, coverage));
    dm.setFocusedTest('loop');
    const text = hoverText(4, 'i')!;
    assert.ok(text.includes('v50;') && !text.includes('v51;'), text);
    assert.ok(text.includes('60 values, first 50 shown'), text);
  });

  test('a series of 50 is shown whole', () => {
    dm.setTestValues(makeBucket({
      id: 'loop', label: 'Loop', captures: Array.from({ length: 50 }, (_, n) => capture('i', `v${n + 1};`, 0)),
    }, coverage));
    dm.setFocusedTest('loop');
    const text = hoverText(4, 'i')!;
    assert.ok(text.includes('v50;') && text.includes('50 values') && !text.includes('shown'), text);
  });

  test('after an edit the hover says the values are old, and is on the line the statement is on now', () => {
    assert.ok(!hoverText(4, 'i')!.includes('before the last edit'));
    dm.markStale(FILE, [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: '\n' }]);
    const text = hoverText(5, 'i')!;
    assert.ok(text.includes('i = 1') && text.includes('i = 3'), text);
    assert.ok(text.includes('From before the last edit of this file.'), text);
    assert.strictEqual(hoverText(4, 'i'), undefined, 'not on the line it was on in the run');
    assert.ok(!hoverText(4, 'i', OTHER)!.includes('before the last edit'), 'another file is not old');
  });

  test('in a scratch file the values come from the scratch result', () => {
    const scratchFile = path.join(WS, 'scratch1', 'scratch1.al');
    dm.setScratchResult(scratchResult({
      capturedValues: [capture('s', '5', 0, 'Run', 'scratch1.al')],
      coverageV2: coverageOf([{ id: 0, scope: 'Run', line: 2, column: 1, hits: 1 }], 'scratch1.al'),
    }), scratchFile, path.dirname(scratchFile));
    const text = hoverText(2, 's', scratchFile)!;
    assert.ok(text.includes('s = 5') && text.includes('Scratch run'), text);
    assert.ok(hoverText(4, 'i')!.includes('i = 1'), 'a project file still shows the focused test');
  });
});
