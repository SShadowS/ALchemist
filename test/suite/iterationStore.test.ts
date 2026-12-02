import * as assert from 'assert';
import * as path from 'path';
import { IterationStore } from '../../src/iteration/iterationStore';
import { IterationData } from '../../src/iteration/types';

function makeSingleLoop(): IterationData[] {
  return [{
    loopId: 'L0',
    sourceFile: 'src/Test.al',
    loopLine: 3,
    loopEndLine: 10,
    parentLoopId: null,
    parentIteration: null,
    iterationCount: 5,
    steps: [
      { iteration: 1, capturedValues: [{ variableName: 'i', value: '1' }, { variableName: 'Result', value: '10' }], messages: ['small: 10'], linesExecuted: [3, 4, 5, 7, 8, 10] },
      { iteration: 2, capturedValues: [{ variableName: 'i', value: '2' }, { variableName: 'Result', value: '20' }], messages: ['small: 20'], linesExecuted: [3, 4, 5, 7, 8, 10] },
      { iteration: 3, capturedValues: [{ variableName: 'i', value: '3' }, { variableName: 'Result', value: '30' }], messages: ['big: 30'], linesExecuted: [3, 4, 5, 6, 10] },
      { iteration: 4, capturedValues: [{ variableName: 'i', value: '4' }, { variableName: 'Result', value: '40' }], messages: ['big: 40'], linesExecuted: [3, 4, 5, 6, 10] },
      { iteration: 5, capturedValues: [{ variableName: 'i', value: '5' }, { variableName: 'Result', value: '50' }], messages: ['big: 50'], linesExecuted: [3, 4, 5, 6, 10] },
    ],
  }];
}

suite('IterationStore', () => {
  test('load populates loops', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    const loops = store.getLoops();
    assert.strictEqual(loops.length, 1);
    assert.strictEqual(loops[0].loopId, 'L0');
    assert.strictEqual(loops[0].iterationCount, 5);
    assert.strictEqual(loops[0].currentIteration, 0); // starts in "show all" mode
  });

  test('getLoop returns loop info', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    const loop = store.getLoop('L0');
    assert.strictEqual(loop.loopLine, 3);
    assert.strictEqual(loop.loopEndLine, 10);
  });

  test('getLoop throws for unknown loopId', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    assert.throws(() => store.getLoop('UNKNOWN'));
  });

  test('getStep returns iteration data', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    const step = store.getStep('L0', 1);
    assert.strictEqual(step.iteration, 1);
    assert.strictEqual(step.capturedValues.get('i'), '1');
    assert.strictEqual(step.capturedValues.get('Result'), '10');
    assert.deepStrictEqual(step.messages, ['small: 10']);
    assert.ok(step.linesExecuted.has(3));
  });

  test('setIteration updates currentIteration', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    const step = store.setIteration('L0', 3)!;
    assert.strictEqual(step.iteration, 3);
    assert.strictEqual(store.getLoop('L0').currentIteration, 3);
  });

  test('nextIteration advances by one', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    store.setIteration('L0', 2);
    const step = store.nextIteration('L0')!;
    assert.strictEqual(step.iteration, 3);
  });

  test('nextIteration wraps at end', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    store.setIteration('L0', 5);
    const step = store.nextIteration('L0')!;
    assert.strictEqual(step.iteration, 5);
  });

  test('prevIteration goes back by one', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    store.setIteration('L0', 3);
    const step = store.prevIteration('L0')!;
    assert.strictEqual(step.iteration, 2);
  });

  test('prevIteration stops at first', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    store.setIteration('L0', 1);
    const step = store.prevIteration('L0')!;
    assert.strictEqual(step.iteration, 1);
  });

  test('nextIteration from show-all goes to first', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    store.showAll('L0');
    const step = store.nextIteration('L0')!;
    assert.strictEqual(step.iteration, 1);
  });

  test('prevIteration from show-all goes to last', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    store.showAll('L0');
    const step = store.prevIteration('L0')!;
    assert.strictEqual(step.iteration, 5);
  });

  test('there is no first or last: the counter and the table cover them', () => {
    const store: any = new IterationStore();
    assert.strictEqual(store.firstIteration, undefined);
    assert.strictEqual(store.lastIteration, undefined);
  });

  test('a step exposes its records with their statement next to the Map and the message texts', () => {
    const store = new IterationStore();
    store.load([{
      ...makeSingleLoop()[0],
      iterationCount: 1,
      steps: [{
        iteration: 1,
        capturedValues: [
          { variableName: 'total', value: '1', scopeName: 'OnRun', statementId: 4 },
          { variableName: 'total', value: '9', scopeName: 'Calc', statementId: 7 },
        ],
        messages: ['hello'],
        messageRecords: [{ text: 'hello', scopeName: 'OnRun', statementId: 5 }],
        linesExecuted: [3],
      }],
    }], '/ws');
    const step = store.getStep('L0', 1);
    assert.deepStrictEqual(step.captureRecords, [
      { variableName: 'total', value: '1', scopeName: 'OnRun', statementId: 4 },
      { variableName: 'total', value: '9', scopeName: 'Calc', statementId: 7 },
    ]);
    assert.deepStrictEqual(step.messageRecords, [{ text: 'hello', scopeName: 'OnRun', statementId: 5 }]);
    assert.strictEqual(step.capturedValues.get('total'), '9', 'the Map keeps the last value per name');
    assert.deepStrictEqual(step.messages, ['hello']);
  });

  test('a step with no message records has an empty list', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    assert.deepStrictEqual(store.getStep('L0', 1).messageRecords, []);
    assert.strictEqual(store.getStep('L0', 1).captureRecords.length, 2);
  });

  test('changing what getStep returned does not change the store', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    store.getStep('L0', 1).captureRecords.pop();
    assert.strictEqual(store.getStep('L0', 1).captureRecords.length, 2);
  });

  test('showAll sets currentIteration to 0', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    store.setIteration('L0', 3);
    store.showAll('L0');
    assert.strictEqual(store.getLoop('L0').currentIteration, 0);
    assert.strictEqual(store.isShowingAll('L0'), true);
  });

  test('isShowingAll returns true after load (default is show-all)', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    assert.strictEqual(store.isShowingAll('L0'), true);
  });

  test('isShowingAll returns false after stepping', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    store.setIteration('L0', 1);
    assert.strictEqual(store.isShowingAll('L0'), false);
  });

  test('clear resets all state', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    store.clear();
    assert.strictEqual(store.getLoops().length, 0);
  });
});

function makeNestedLoops(): IterationData[] {
  return [
    {
      loopId: 'L0', sourceFile: 'src/Test.al', loopLine: 3, loopEndLine: 12,
      parentLoopId: null, parentIteration: null, iterationCount: 3,
      steps: [
        { iteration: 1, capturedValues: [{ variableName: 'i', value: '1' }], messages: [], linesExecuted: [3, 4, 5, 12] },
        { iteration: 2, capturedValues: [{ variableName: 'i', value: '2' }], messages: [], linesExecuted: [3, 4, 5, 12] },
        { iteration: 3, capturedValues: [{ variableName: 'i', value: '3' }], messages: [], linesExecuted: [3, 4, 5, 12] },
      ],
    },
    {
      loopId: 'L1-i1', sourceFile: 'src/Test.al', loopLine: 5, loopEndLine: 9,
      parentLoopId: 'L0', parentIteration: 1, iterationCount: 2,
      steps: [
        { iteration: 1, capturedValues: [{ variableName: 'j', value: '1' }], messages: ['1x1'], linesExecuted: [5, 6, 7, 9] },
        { iteration: 2, capturedValues: [{ variableName: 'j', value: '2' }], messages: ['1x2'], linesExecuted: [5, 6, 7, 9] },
      ],
    },
    {
      loopId: 'L1-i2', sourceFile: 'src/Test.al', loopLine: 5, loopEndLine: 9,
      parentLoopId: 'L0', parentIteration: 2, iterationCount: 2,
      steps: [
        { iteration: 1, capturedValues: [{ variableName: 'j', value: '1' }], messages: ['2x1'], linesExecuted: [5, 6, 7, 9] },
        { iteration: 2, capturedValues: [{ variableName: 'j', value: '2' }], messages: ['2x2'], linesExecuted: [5, 6, 7, 9] },
      ],
    },
  ];
}

suite('IterationStore — nested loops', () => {
  test('getNestedLoops returns inner loops for specific outer iteration', () => {
    const store = new IterationStore();
    store.load(makeNestedLoops(), '/ws');
    const nested = store.getNestedLoops('L0', 1);
    assert.strictEqual(nested.length, 1);
    assert.strictEqual(nested[0].loopId, 'L1-i1');
  });

  test('getNestedLoops returns empty for iteration with no inner loops', () => {
    const store = new IterationStore();
    store.load(makeNestedLoops(), '/ws');
    const nested = store.getNestedLoops('L0', 3);
    assert.strictEqual(nested.length, 0);
  });

  test('inner loops step independently from outer', () => {
    const store = new IterationStore();
    store.load(makeNestedLoops(), '/ws');
    store.setIteration('L0', 2);
    store.setIteration('L1-i1', 2);
    assert.strictEqual(store.getLoop('L0').currentIteration, 2);
    assert.strictEqual(store.getLoop('L1-i1').currentIteration, 2);
  });
});

suite('IterationStore — changed values', () => {
  test('getChangedValues returns changed variable names', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    const changed = store.getChangedValues('L0', 3);
    assert.ok(changed.includes('i'));
    assert.ok(changed.includes('Result'));
  });

  test('getChangedValues returns empty for first iteration', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    const changed = store.getChangedValues('L0', 1);
    assert.strictEqual(changed.length, 0);
  });

  test('getChangedValues detects unchanged variables', () => {
    const data: IterationData[] = [{
      loopId: 'L0', sourceFile: 'src/Test.al', loopLine: 1, loopEndLine: 5,
      parentLoopId: null, parentIteration: null, iterationCount: 2,
      steps: [
        { iteration: 1, capturedValues: [{ variableName: 'x', value: '10' }, { variableName: 'y', value: '20' }], messages: [], linesExecuted: [1, 2, 3] },
        { iteration: 2, capturedValues: [{ variableName: 'x', value: '10' }, { variableName: 'y', value: '30' }], messages: [], linesExecuted: [1, 2, 3] },
      ],
    }];
    const store = new IterationStore();
    store.load(data, '/ws');
    const changed = store.getChangedValues('L0', 2);
    assert.ok(!changed.includes('x'));
    assert.ok(changed.includes('y'));
  });
});

suite('IterationStore — events', () => {
  test('onDidChange fires on setIteration', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    const events: string[] = [];
    store.onDidChange((e) => events.push(e.kind));
    store.setIteration('L0', 3);
    assert.ok(events.includes('iteration-changed'));
  });

  test('onDidChange fires on showAll', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    const events: string[] = [];
    store.onDidChange((e) => events.push(e.kind));
    store.showAll('L0');
    assert.ok(events.includes('show-all'));
  });

  test('dispose removes listener', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/ws');
    const events: string[] = [];
    const sub = store.onDidChange((e) => events.push(e.kind));
    sub.dispose();
    store.setIteration('L0', 2);
    assert.strictEqual(events.length, 0);
  });
});

suite('IterationStore — path resolution', () => {
  test('load resolves sourceFile to absolute path', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/workspace');
    const loop = store.getLoop('L0');
    assert.ok(loop.sourceFile.includes('Test.al'));
    assert.ok(path.isAbsolute(loop.sourceFile));
  });

  test('getLoops returns resolved absolute sourceFile', () => {
    const store = new IterationStore();
    store.load(makeSingleLoop(), '/workspace');
    const loops = store.getLoops();
    assert.ok(path.isAbsolute(loops[0].sourceFile));
  });

  test('load tolerates v2 wire-format omissions (messages/linesExecuted/capturedValues undefined)', () => {
    // Plan E3 Group C tightened the runner's wire format: per the
    // WhenWritingNull serialization policy, fields with empty/null values
    // are omitted entirely rather than emitted as `null` or `[]`. The
    // outputParser passes the JSON through unchanged, so when a step has
    // no messages, no captures, or no executed lines, those fields arrive
    // as `undefined` here. Without coercion, downstream
    // IterationTablePanel.updateContent crashes reading `step.messages.length`.
    const store = new IterationStore();
    const sparseLoop: IterationData[] = [{
      loopId: 'L0',
      sourceFile: 'src/Test.al',
      loopLine: 3,
      loopEndLine: 5,
      parentLoopId: null,
      parentIteration: null,
      iterationCount: 1,
      steps: [
        // Wire-format-realistic shape: omitted fields arrive as undefined.
        { iteration: 1 } as any,
      ],
    }];
    store.load(sparseLoop, '/ws');

    const step = store.getStep('L0', 1);
    assert.deepStrictEqual([...step.capturedValues.entries()], [],
      'capturedValues must coerce to empty Map when wire omits the array');
    assert.deepStrictEqual(step.messages, [],
      'messages must coerce to empty array when wire omits the field');
    assert.deepStrictEqual([...step.linesExecuted], [],
      'linesExecuted must coerce to empty Set when wire omits the array');
  });

  suite('non-navigable loops (unsegmentable / zero iterations)', () => {
    function unsegmentable(): IterationData[] {
      return [{
        loopId: '0', sourceFile: 'src/X.al', loopLine: 6, loopEndLine: 6,
        parentLoopId: null, parentIteration: null, iterationCount: 0,
        unsegmentable: 'emptyBody', closedBy: 'exit', steps: [],
      }];
    }

    test('load lists the loop but it is not navigable', () => {
      const store = new IterationStore();
      store.load(unsegmentable(), '/ws');
      assert.strictEqual(store.getLoops().length, 1);
      assert.strictEqual(store.isNavigable('0'), false);
      assert.strictEqual(store.getLoop('0').unsegmentable, 'emptyBody');
    });

    test('stepping a non-navigable loop never throws (the review bug)', () => {
      const store = new IterationStore();
      store.load(unsegmentable(), '/ws');
      assert.doesNotThrow(() => {
        assert.strictEqual(store.setIteration('0', 1), undefined);
        assert.strictEqual(store.nextIteration('0'), undefined);
        assert.strictEqual(store.prevIteration('0'), undefined);
      });
    });

    test('a segmentable loop is navigable and steps normally', () => {
      const store = new IterationStore();
      store.load(makeSingleLoop(), '/ws');
      assert.strictEqual(store.isNavigable('L0'), true);
      assert.ok(store.setIteration('L0', 2));
      assert.strictEqual(store.getStep('L0', 2).capturedValues.get('i'), '2');
    });
  });
});
