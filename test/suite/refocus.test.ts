import * as assert from 'assert';
import * as path from 'path';
import { refocus, paintVisibleEditors, paintLoop, RefocusDeps } from '../../src/extension';
import { DecorationManager } from '../../src/editor/decorations';
import { IterationStore } from '../../src/iteration/iterationStore';
import { IterationData } from '../../src/iteration/types';
import { WS, FILE, TESTS, DecorationCall, fakeEditor, lastTexts, capture, coverageOf, makeBucket } from '../helpers/decorationFakes';

const loopOf = (over: Partial<IterationData> = {}): IterationData => ({
  loopId: '0', sourceFile: 'src/Foo.al', loopLine: 3, loopEndLine: 5,
  parentLoopId: null, parentIteration: null, iterationCount: 3,
  steps: [1, 2, 3].map(iteration => ({
    iteration, capturedValues: [{ variableName: 'x', value: `step ${iteration}`, scopeName: 'S', statementId: 0 }], messages: [], linesExecuted: [3],
  })),
  ...over,
});

suite('refocus', () => {
  const coverage = coverageOf([{ id: 0, scope: 'S', line: 3, column: 1, hits: 2 }]);
  let dm: DecorationManager;
  let store: IterationStore;
  let calls: DecorationCall[];
  let contexts: Array<[string, boolean]>;
  let deps: RefocusDeps;
  let window: { activeTextEditor: any; visibleTextEditors: any[] };
  /** How many times each visible editor was painted: one clear of the value type per paint. */
  const paints = () => calls.filter(c => c.type === (dm as any).capturedValueDecorationType && c.ranges.length === 0).length;

  /** An editor on `file` with the cursor on a 0-based line. */
  function editorAt(file: string, line: number, languageId = 'al'): any {
    const editor = fakeEditor(file, calls);
    editor.document.languageId = languageId;
    editor.selection = { active: { line, character: 0 } };
    return editor;
  }

  setup(() => {
    dm = new DecorationManager(__dirname);
    store = new IterationStore();
    calls = [];
    contexts = [];
    window = { activeTextEditor: undefined, visibleTextEditors: [] };
    deps = {
      manager: dm,
      tests: () => [{ id: 'a', file: TESTS, line: 4 }, { id: 'b', file: TESTS, line: 12 }],
      window,
      iterationStore: store,
      setContext: (key, value) => { contexts.push([key, value]); },
    };
    dm.setTestValues(makeBucket({ id: 'a', captures: [capture('x', '1', 0)], loops: [loopOf()] }, coverage));
    dm.setTestValues(makeBucket({ id: 'b', captures: [capture('x', '2', 0)] }, coverage));
  });
  teardown(() => dm.dispose());

  test('a new focus repaints every visible AL editor, loads its loops and arms the iteration keys', () => {
    const json = editorAt(path.join(WS, 'app.json'), 0, 'json');
    window.activeTextEditor = editorAt(TESTS, 6);
    window.visibleTextEditors = [window.activeTextEditor, editorAt(FILE, 0), json];

    refocus(deps);

    assert.strictEqual(dm.getFocusedTest(), 'a');
    assert.strictEqual(paints(), 2, 'both AL editors, not the json one');
    assert.deepStrictEqual(store.getLoops().map(l => l.sourceFile), [FILE], 'resolved against the app folder of the bucket');
    assert.deepStrictEqual(contexts, [['alchemist.hasIterationData', true]]);
  });

  test('a cursor move inside the same test repaints nothing and reloads nothing', () => {
    window.activeTextEditor = editorAt(TESTS, 6);
    window.visibleTextEditors = [window.activeTextEditor];
    refocus(deps);
    store.setIteration('0', 3);
    calls.length = 0;
    contexts.length = 0;

    window.activeTextEditor.selection.active.line = 8;
    refocus(deps);

    assert.strictEqual(calls.length, 0);
    assert.deepStrictEqual(contexts, []);
    assert.strictEqual(store.getCurrentIteration('0'), 3, 'the stepped loop is left alone');
  });

  test('a focus change loads the loops of the new test, starts at All and paints the All view', () => {
    dm.setTestValues(makeBucket({ id: 'b', captures: [capture('x', '2', 0)], loops: [loopOf()] }, coverage));
    const foo = editorAt(FILE, 0);
    window.activeTextEditor = editorAt(TESTS, 6);
    window.visibleTextEditors = [window.activeTextEditor, foo];
    refocus(deps);
    store.setIteration('0', 3);
    calls.length = 0;

    window.activeTextEditor.selection.active.line = 14;
    refocus(deps);

    assert.strictEqual(dm.getFocusedTest(), 'b');
    assert.strictEqual(store.getCurrentIteration('0'), 0, 'All, not iteration 3 of the test that had the focus');
    assert.deepStrictEqual(lastTexts(calls, (dm as any).capturedValueDecorationType), ['  x = 2']);
  });

  test('a result that lands goes back to All', () => {
    window.activeTextEditor = editorAt(TESTS, 6);
    window.visibleTextEditors = [window.activeTextEditor, editorAt(FILE, 0)];
    refocus(deps);
    store.setIteration('0', 2);
    calls.length = 0;

    refocus(deps, true);

    assert.strictEqual(store.getCurrentIteration('0'), 0);
    assert.deepStrictEqual(lastTexts(calls, (dm as any).capturedValueDecorationType), ['  x = 1']);
  });

  test('moving the cursor into another test focuses it; a test with no loops disarms the iteration keys', () => {
    window.activeTextEditor = editorAt(TESTS, 6);
    window.visibleTextEditors = [window.activeTextEditor];
    refocus(deps);
    contexts.length = 0;

    window.activeTextEditor.selection.active.line = 14;
    refocus(deps);

    assert.strictEqual(dm.getFocusedTest(), 'b');
    assert.deepStrictEqual(store.getLoops(), []);
    assert.deepStrictEqual(contexts, [['alchemist.hasIterationData', false]]);
  });

  test('a cursor test that never ran is focused, with no loops', () => {
    deps.tests = () => [{ id: 'new', file: TESTS, line: 0 }];
    window.activeTextEditor = editorAt(TESTS, 2);
    window.visibleTextEditors = [window.activeTextEditor];
    refocus(deps);
    assert.strictEqual(dm.getFocusedTest(), 'new');
    assert.deepStrictEqual(store.getLoops(), []);
  });

  test('with no cursor test the first test that reached the active file is focused', () => {
    window.activeTextEditor = editorAt(FILE, 0);
    window.visibleTextEditors = [window.activeTextEditor];
    refocus(deps);
    assert.strictEqual(dm.getFocusedTest(), 'a');
  });

  test('an active editor that is not AL keeps the focus', () => {
    dm.setFocusedTest('b');
    window.activeTextEditor = editorAt(TESTS, 6, 'json');
    refocus(deps);
    assert.strictEqual(dm.getFocusedTest(), 'b');
    assert.strictEqual(calls.length, 0);
  });

  test('no active editor keeps the focus', () => {
    dm.setFocusedTest('b');
    refocus(deps);
    assert.strictEqual(dm.getFocusedTest(), 'b');
    assert.deepStrictEqual(contexts, []);
  });

  test('forced, it repaints and reloads although the focus did not change: a result just landed', () => {
    window.activeTextEditor = editorAt(TESTS, 6);
    window.visibleTextEditors = [window.activeTextEditor];
    refocus(deps);
    dm.setTestValues(makeBucket({ id: 'a', captures: [capture('x', '9', 0)], loops: [loopOf({ iterationCount: 7 })] }, coverage));
    calls.length = 0;

    refocus(deps, true);

    assert.strictEqual(paints(), 1);
    assert.strictEqual(store.getLoops()[0].iterationCount, 7);
  });

  test('a loop that cannot be stepped does not arm the iteration keys', () => {
    dm.setTestValues(makeBucket({ id: 'a', loops: [loopOf({ steps: [], unsegmentable: 'emptyBody' })] }, coverage));
    window.activeTextEditor = editorAt(TESTS, 6);
    refocus(deps);
    assert.strictEqual(store.getLoops().length, 1);
    assert.deepStrictEqual(contexts, [['alchemist.hasIterationData', false]]);
  });

  test('paintVisibleEditors paints AL editors only', () => {
    window.visibleTextEditors = [editorAt(FILE, 0), editorAt(path.join(WS, 'app.json'), 0, 'json')];
    paintVisibleEditors(deps);
    assert.strictEqual(paints(), 1);
  });
});

suite('painting a stepped loop', () => {
  const OTHER = path.join(WS, 'src', 'Other.al');
  type Painted = ['all', string] | ['step', string, number, string[], { start: number; end: number }];
  let store: IterationStore;
  let painted: Painted[];
  let deps: Pick<RefocusDeps, 'manager' | 'window' | 'iterationStore'>;
  const editor = (file: string, languageId = 'al'): any => ({ document: { uri: { fsPath: file }, languageId } });

  setup(() => {
    store = new IterationStore();
    store.load([
      loopOf(),
      loopOf({ loopId: 'inner', loopLine: 4, loopEndLine: 4, parentLoopId: '0', parentIteration: 1 }),
      loopOf({ loopId: 'other', sourceFile: 'src/Other.al' }),
    ], WS);
    painted = [];
    deps = {
      manager: {
        paint: (e: any) => { painted.push(['all', e.document.uri.fsPath]); },
        applyIterationView: (e: any, step: any, changed: string[], range: any) => {
          painted.push(['step', e.document.uri.fsPath, step.iteration, changed, range]);
        },
      } as any,
      window: { activeTextEditor: undefined, visibleTextEditors: [editor(FILE), editor(OTHER), editor(FILE)] },
      iterationStore: store,
    };
  });

  test('a step paints that iteration in every visible editor of the loop file, and no other editor', () => {
    store.setIteration('0', 2);
    paintLoop(deps, '0');
    const expected: Painted = ['step', FILE, 2, ['x'], { start: 3, end: 5 }];
    assert.deepStrictEqual(painted, [expected, expected]);
  });

  test('no editor is active when the table steps: the file is still painted', () => {
    store.setIteration('other', 3);
    paintLoop(deps, 'other');
    assert.deepStrictEqual(painted, [['step', OTHER, 3, ['x'], { start: 3, end: 5 }]]);
  });

  test('back to All paints the All view', () => {
    store.setIteration('0', 2);
    store.showAll('0');
    paintLoop(deps, '0');
    assert.deepStrictEqual(painted, [['all', FILE], ['all', FILE]]);
  });

  test('a loop whose file is not visible paints nothing', () => {
    deps.window.visibleTextEditors = [editor(OTHER)];
    store.setIteration('0', 2);
    paintLoop(deps, '0');
    assert.deepStrictEqual(painted, []);
  });

  test('of two stepped loops in one file the one just stepped is painted', () => {
    deps.window.visibleTextEditors = [editor(FILE)];
    store.setIteration('0', 2);
    store.setIteration('inner', 3);
    paintLoop(deps, 'inner');
    assert.deepStrictEqual(painted, [['step', FILE, 3, ['x'], { start: 4, end: 4 }]]);
  });

  test('a loop back at All leaves another stepped loop of the file painted', () => {
    deps.window.visibleTextEditors = [editor(FILE)];
    store.setIteration('inner', 3);
    paintLoop(deps, '0');
    assert.deepStrictEqual(painted, [['step', FILE, 3, [], { start: 4, end: 4 }]]);
  });

  test('a repaint of the visible editors keeps a stepped loop stepped, without a flash', () => {
    store.setIteration('other', 2);
    paintVisibleEditors(deps);
    assert.deepStrictEqual(painted, [['all', FILE], ['step', OTHER, 2, [], { start: 3, end: 5 }], ['all', FILE]]);
  });

  test('an unknown loop throws nothing', () => {
    assert.doesNotThrow(() => paintLoop(deps, 'gone'));
    assert.deepStrictEqual(painted, []);
  });
});
