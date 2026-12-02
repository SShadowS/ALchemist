import * as assert from 'assert';
import * as path from 'path';
import { refocus, paintVisibleEditors, RefocusDeps } from '../../src/extension';
import { DecorationManager } from '../../src/editor/decorations';
import { IterationStore } from '../../src/iteration/iterationStore';
import { IterationData } from '../../src/iteration/types';
import { WS, FILE, TESTS, DecorationCall, fakeEditor, capture, coverageOf, makeBucket } from '../helpers/decorationFakes';

const loopOf = (over: Partial<IterationData> = {}): IterationData => ({
  loopId: '0', sourceFile: 'src/Foo.al', loopLine: 3, loopEndLine: 5,
  parentLoopId: null, parentIteration: null, iterationCount: 2,
  steps: [
    { iteration: 1, capturedValues: [], messages: [], linesExecuted: [3] },
    { iteration: 2, capturedValues: [], messages: [], linesExecuted: [3] },
  ],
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
    store.setIteration('0', 2);
    calls.length = 0;
    contexts.length = 0;

    window.activeTextEditor.selection.active.line = 8;
    refocus(deps);

    assert.strictEqual(calls.length, 0);
    assert.deepStrictEqual(contexts, []);
    assert.strictEqual(store.getCurrentIteration('0'), 2, 'the stepped loop is left alone');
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
