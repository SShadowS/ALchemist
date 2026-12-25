import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import * as vscode from 'vscode';
import { ProfileStore } from '../../src/profile/recordOps';
import {
  refocus, paintVisibleEditors, paintLoop, RefocusDeps, ResultDeps,
  focusOn, focusTestCommand, clearResults, documentEdited, handleTestResult, showScratchLoops, unsavedAlFiles,
  recordsBucket, showRecords, RecordsHost, followRecordStep,
} from '../../src/extension';
import { RecordStep } from '../../src/records/recordReplay';
import { ExecutionResult } from '../../src/runner/outputParser';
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
  let deps: ResultDeps;
  let status: string[];
  let log: string[];
  let window: { activeTextEditor: any; visibleTextEditors: any[] };
  const mainApp: any = { id: 'main', name: 'MainApp', path: WS };
  const testApp: any = { id: 'test', name: 'MainApp.Test', path: path.resolve('/ws-test') };
  const unrelatedApp: any = { id: 'unrelated', name: 'Unrelated', path: path.resolve('/unrelated') };
  /** The color id of every inline text set since `calls` was last emptied. */
  const colors = () => calls.flatMap(c => c.ranges).filter(r => r.renderOptions?.after).map(r => r.renderOptions.after.color?.id);
  const testResult = (over: Partial<ExecutionResult> = {}): ExecutionResult => ({
    mode: 'test', tests: [], messages: [], stderrOutput: [], summary: { passed: 1, failed: 0, errors: 0, total: 1 },
    coverage: [], exitCode: 0, durationMs: 1, capturedValues: [], cached: false, iterations: [], ...over,
  });
  const nothingAffected = () => testResult({ summary: { passed: 0, failed: 0, errors: 0, total: 0, affected: { ran: 0, skipped: 4, skippedFailing: 0 } } });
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
    status = [];
    log = [];
    deps = {
      manager: dm,
      tests: () => [{ id: 'a', file: TESTS, line: 4 }, { id: 'b', file: TESTS, line: 12 }],
      window,
      iterationStore: store,
      setContext: (key, value) => { contexts.push([key, value]); },
      status: {
        setFocus: (label) => { status.push(`focus ${label}`); },
        setResult: () => { status.push('result'); },
        clearResult: () => { status.push('clearResult'); },
      },
      log: {
        appendLine: (text) => { log.push(text); },
        displayResult: (_result, name) => { log.push(`result of ${name}`); },
      },
      // MainApp.Test depends on MainApp; Unrelated stands alone.
      model: {
        getDependencies: (id) => (id === 'test' ? [testApp, mainApp] : id === 'unrelated' ? [unrelatedApp] : []) as any,
      },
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

  suite('a scratch run takes the one loop store', () => {
    const SCRATCH = path.resolve('/scratch/scratch1.al');
    const scratchLoop = loopOf({ loopId: 's', sourceFile: 'scratch1.al', iterationCount: 5 });

    test('its loops load, relative to its folder, and arm the iteration keys', () => {
      window.visibleTextEditors = [editorAt(SCRATCH, 0)];
      showScratchLoops(deps, [scratchLoop], SCRATCH);
      assert.deepStrictEqual(store.getLoops().map(l => l.sourceFile), [SCRATCH]);
      assert.strictEqual(paints(), 1);
      assert.deepStrictEqual(contexts, [['alchemist.hasIterationData', true]]);
    });

    test('back in the focused test its loops are loaded again, though the focus did not change', () => {
      window.activeTextEditor = editorAt(TESTS, 6);
      window.visibleTextEditors = [window.activeTextEditor];
      refocus(deps);
      showScratchLoops(deps, [], SCRATCH);
      assert.deepStrictEqual(store.getLoops(), []);
      contexts.length = 0;

      refocus(deps);

      assert.deepStrictEqual(store.getLoops().map(l => l.sourceFile), [FILE]);
      assert.deepStrictEqual(contexts, [['alchemist.hasIterationData', true]]);
      calls.length = 0;
      refocus(deps);
      assert.strictEqual(calls.length, 0, 'once only');
    });

    test('a cursor move in the scratch file keeps the scratch loops', () => {
      window.activeTextEditor = editorAt(TESTS, 6);
      refocus(deps);
      window.activeTextEditor = editorAt(SCRATCH, 0);
      window.visibleTextEditors = [window.activeTextEditor];
      showScratchLoops(deps, [scratchLoop], SCRATCH);

      window.activeTextEditor.selection.active.line = 3;
      refocus(deps);

      assert.deepStrictEqual(store.getLoops().map(l => l.loopId), ['s']);
    });
  });

  suite('the status bar names the focused test', () => {
    test('a new focus sends its label; a cursor move inside the test sends nothing', () => {
      dm.setTestValues(makeBucket({ id: 'a', label: 'TestA', captures: [capture('x', '1', 0)] }, coverage));
      window.activeTextEditor = editorAt(TESTS, 6);
      refocus(deps);
      window.activeTextEditor.selection.active.line = 8;
      refocus(deps);
      assert.deepStrictEqual(status, ['focus TestA']);
    });

    test('a focused test with no bucket has no label', () => {
      deps.tests = () => [{ id: 'new', file: TESTS, line: 0 }];
      window.activeTextEditor = editorAt(TESTS, 2);
      refocus(deps);
      assert.deepStrictEqual(status, ['focus undefined']);
    });

    test('a forced refocus sends the label again: its bucket may be new', () => {
      window.activeTextEditor = editorAt(TESTS, 6);
      refocus(deps);
      refocus(deps, true);
      assert.deepStrictEqual(status, ['focus a', 'focus a']);
    });
  });

  suite('focusOn: Focus Test sets the focus by hand', () => {
    test('focuses the test, loads its loops, repaints and names it in the status bar', () => {
      window.activeTextEditor = editorAt(FILE, 0);
      window.visibleTextEditors = [window.activeTextEditor];
      dm.setFocusedTest('b');
      focusOn(deps, 'a');
      assert.strictEqual(dm.getFocusedTest(), 'a');
      assert.deepStrictEqual(lastTexts(calls, (dm as any).capturedValueDecorationType), ['  x = 1']);
      assert.strictEqual(store.getLoops().length, 1);
      assert.deepStrictEqual(status, ['focus a']);
      assert.deepStrictEqual(contexts, [['alchemist.hasIterationData', true]]);
    });

    test('picking the test that already has the focus repaints nothing', () => {
      window.activeTextEditor = editorAt(FILE, 0);
      window.visibleTextEditors = [window.activeTextEditor];
      dm.setFocusedTest('a');
      focusOn(deps, 'a');
      assert.strictEqual(calls.length, 0);
    });

    test('a cursor move inside the test the cursor was in keeps the hand-picked focus', () => {
      window.activeTextEditor = editorAt(TESTS, 6);
      window.visibleTextEditors = [window.activeTextEditor];
      refocus(deps);
      focusOn(deps, 'b');
      calls.length = 0;

      window.activeTextEditor.selection.active.line = 8;
      refocus(deps);

      assert.strictEqual(dm.getFocusedTest(), 'b');
      assert.strictEqual(calls.length, 0);
    });

    test('rule 1 still wins when the cursor enters another test, and from then on', () => {
      deps.tests = () => [{ id: 'a', file: TESTS, line: 4 }, { id: 'b', file: TESTS, line: 12 }, { id: 'c', file: TESTS, line: 20 }];
      window.activeTextEditor = editorAt(TESTS, 6);
      refocus(deps);
      focusOn(deps, 'b');

      window.activeTextEditor.selection.active.line = 22;
      refocus(deps);
      assert.strictEqual(dm.getFocusedTest(), 'c');

      window.activeTextEditor.selection.active.line = 6;
      refocus(deps);
      assert.strictEqual(dm.getFocusedTest(), 'a', 'the hold ended when the cursor left the test');
    });

    test('the hand-picked focus survives a result that lands', () => {
      window.activeTextEditor = editorAt(TESTS, 6);
      refocus(deps);
      focusOn(deps, 'b');
      refocus(deps, true);
      assert.strictEqual(dm.getFocusedTest(), 'b');
    });

    test('with no editor it still focuses', () => {
      focusOn(deps, 'b');
      assert.strictEqual(dm.getFocusedTest(), 'b');
    });
  });

  suite('focusTestCommand', () => {
    let picks: any[][];
    let infos: string[];
    let answer: (items: any[]) => any;
    const originals = { pick: vscode.window.showQuickPick, info: vscode.window.showInformationMessage };

    setup(() => {
      picks = [];
      infos = [];
      answer = () => undefined;
      (vscode.window as any).showQuickPick = async (items: any[]) => { picks.push(items); return answer(items); };
      (vscode.window as any).showInformationMessage = (text: string) => { infos.push(text); };
    });
    teardown(() => {
      (vscode.window as any).showQuickPick = originals.pick;
      (vscode.window as any).showInformationMessage = originals.info;
    });

    test('lists the tests that reached the active file, failing first, and focuses the pick', async () => {
      dm.setTestValues(makeBucket({ id: 'f', label: 'Fails', failed: true, captures: [capture('x', '3', 0)] }, coverage));
      dm.setTestValues(makeBucket({ id: 'o', label: 'Elsewhere', captures: [capture('x', '4', 0, 'S', TESTS)] }, coverage));
      window.activeTextEditor = editorAt(FILE, 0);
      window.visibleTextEditors = [window.activeTextEditor];
      answer = items => items[0];

      await focusTestCommand(deps);

      assert.deepStrictEqual(picks[0].map(i => i.label), ['Fails', 'a', 'b']);
      assert.ok(/failed/.test(picks[0][0].description), picks[0][0].description);
      assert.ok(!/failed/.test(picks[0][1].description));
      assert.strictEqual(dm.getFocusedTest(), 'f');
      assert.deepStrictEqual(lastTexts(calls, (dm as any).capturedValueDecorationType), ['  x = 3']);
      assert.deepStrictEqual(infos, []);
    });

    test('a dismissed pick changes nothing', async () => {
      window.activeTextEditor = editorAt(FILE, 0);
      dm.setFocusedTest('b');
      await focusTestCommand(deps);
      assert.strictEqual(picks.length, 1);
      assert.strictEqual(dm.getFocusedTest(), 'b');
      assert.strictEqual(calls.length, 0);
    });

    test('a file no test reached says so and shows no list', async () => {
      window.activeTextEditor = editorAt(TESTS, 0);
      await focusTestCommand(deps);
      assert.deepStrictEqual(infos, ['No test reached this file in the last run.']);
      assert.strictEqual(picks.length, 0);
    });

    test('no editor says the same', async () => {
      await focusTestCommand(deps);
      assert.deepStrictEqual(infos, ['No test reached this file in the last run.']);
    });
  });

  suite('clearResults', () => {
    test('empties buckets, loops, both context keys and the status bar result', () => {
      window.activeTextEditor = editorAt(TESTS, 6);
      window.visibleTextEditors = [window.activeTextEditor];
      refocus(deps);
      contexts.length = 0;
      status.length = 0;

      clearResults(deps);

      assert.deepStrictEqual(dm.getBuckets(), []);
      assert.strictEqual(dm.getFocusedTest(), undefined);
      assert.deepStrictEqual(store.getLoops(), []);
      assert.deepStrictEqual(contexts, [['alchemist.hasResults', false], ['alchemist.hasIterationData', false]]);
      assert.deepStrictEqual(status, ['clearResult']);
    });

    test('a later cursor move or editor switch paints nothing', () => {
      const foo = editorAt(FILE, 0);
      window.activeTextEditor = editorAt(TESTS, 6);
      window.visibleTextEditors = [window.activeTextEditor, foo];
      refocus(deps);
      clearResults(deps);
      calls.length = 0;

      window.activeTextEditor.selection.active.line = 14;
      refocus(deps);
      window.activeTextEditor = foo;
      refocus(deps);
      paintVisibleEditors(deps);

      assert.ok(calls.every(c => c.ranges.length === 0), 'only empty lists are set');
      assert.deepStrictEqual(dm.getBuckets(), []);
    });

    test('an open record timeline shows no test any more', async () => {
      const updates: unknown[] = [];
      const host: RecordsHost = {
        deps, capable: async () => true, shown: 'a',
        panel: { isOpen: true, show: () => {}, update: test => { updates.push(test); } },
      };
      clearResults(deps, host);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepStrictEqual(updates, [undefined]);
      assert.strictEqual(host.shown, undefined);
    });

    test('it ends a hand-picked focus', () => {
      window.activeTextEditor = editorAt(TESTS, 6);
      refocus(deps);
      focusOn(deps, 'b');
      clearResults(deps);
      refocus(deps);
      assert.strictEqual(dm.getFocusedTest(), 'a', 'the cursor test again');
    });
  });

  suite('followRecordStep', () => {
    const inLoop = (loop: number | undefined, iteration: number | undefined): RecordStep =>
      ({ seq: 1, assign: { seq: 1, scopeName: 'S', variableName: 'x', value: '', statementId: 0, loop, iteration } });
    const now = () => store.getLoop('0').currentIteration;
    setup(() => {
      window.activeTextEditor = editorAt(TESTS, 6);
      refocus(deps);
      store.setIteration('0', 3);
    });

    test('a step in a loop steps the loop of the editor to the same iteration', () => {
      followRecordStep(deps, 'a', inLoop(0, 1));
      assert.strictEqual(now(), 1);
      const load: RecordStep = { seq: 2, event: { seq: 2, kind: 'load', operation: 'load', found: true, table: { id: 1, name: 'T' }, temporary: false, loop: 0, iteration: 2 } };
      followRecordStep(deps, 'a', load);
      assert.strictEqual(now(), 2);
    });

    test('a step outside every loop leaves the loops as they are', () => {
      followRecordStep(deps, 'a', inLoop(undefined, undefined));
      assert.strictEqual(now(), 3);
    });

    test('the timeline of another test than the focused one leaves them too: the loops are not of that test', () => {
      followRecordStep(deps, 'b', inLoop(0, 1));
      followRecordStep(deps, undefined, inLoop(0, 1));
      assert.strictEqual(now(), 3);
    });

    test('so do the loops of a scratch run', () => {
      deps.scratchLoops = FILE;
      followRecordStep(deps, 'a', inLoop(0, 1));
      assert.strictEqual(now(), 3);
    });
  });

  suite('documentEdited', () => {
    test('the first edit repaints the editors of that document, dimmed, and no other editor', () => {
      const foo = editorAt(FILE, 0);
      const fooSplit = editorAt(FILE, 0);
      window.activeTextEditor = editorAt(TESTS, 6);
      window.visibleTextEditors = [window.activeTextEditor, foo, fooSplit];
      refocus(deps);
      calls.length = 0;

      documentEdited(deps, FILE);

      assert.strictEqual(paints(), 2, 'both editors of the file, not the test file');
      assert.deepStrictEqual(colors(), Array(4).fill('disabledForeground'), 'a value and a hit count in each');
    });

    test('the first edit added a line above: the repaint puts each text on the line its statement is on now', () => {
      window.activeTextEditor = editorAt(FILE, 0);
      window.visibleTextEditors = [window.activeTextEditor];
      refocus(deps);
      calls.length = 0;

      documentEdited(deps, FILE, [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: '\n' }]);

      // The value and the hit count of line 3 of the run.
      assert.deepStrictEqual(calls.flatMap(c => c.ranges).map(r => r.range.start.line), [3, 3]);
    });

    test('a second edit while stale repaints nothing', () => {
      window.visibleTextEditors = [editorAt(FILE, 0)];
      documentEdited(deps, FILE);
      calls.length = 0;
      documentEdited(deps, FILE);
      assert.strictEqual(calls.length, 0);
    });

    test('an edit of a document no editor shows is remembered', () => {
      documentEdited(deps, FILE);
      assert.strictEqual(dm.markStale(FILE), false);
    });
  });

  suite('the record operations of the last profile run', () => {
    let profiles: ProfileStore;
    let dir: string;
    /** A profile with one routine in each of FILE and TESTS. */
    setup(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alchemist-refocus-'));
      const routine = (id: number, file: string) => [
        { id, callFrame: { functionName: `R${id}`, url: pathToFileURL(file).href, lineNumber: 3 }, children: [id + 1] },
        { id: id + 1, callFrame: { functionName: 'Database (in memory)', url: '' }, isSynthetic: true, children: [id + 2] },
        { id: id + 2, callFrame: { functionName: 'Get "T"', url: '' }, isSynthetic: true, hitCount: 2, children: [] },
      ];
      const file = path.join(dir, 'p.alcpuprofile');
      fs.writeFileSync(file, JSON.stringify({ nodes: [...routine(1, FILE), ...routine(10, TESTS)] }));
      profiles = new ProfileStore(() => {});
      profiles.load([file]);
      deps.profileStore = profiles;
    });
    teardown(() => fs.rmSync(dir, { recursive: true, force: true }));

    test('an edit of a file drops its routines, each time, and no other file\'s', () => {
      documentEdited(deps, FILE);
      assert.deepStrictEqual(profiles.routines().map(r => r.routine), ['R10']);
      documentEdited(deps, TESTS);
      documentEdited(deps, TESTS);
      assert.deepStrictEqual(profiles.routines(), []);
    });

    test('Clear Results empties the store', () => {
      clearResults(deps);
      assert.deepStrictEqual(profiles.routines(), []);
    });

    test('a normal test result leaves the store alone', () => {
      handleTestResult(deps, testResult(), testApp, dm.stamp());
      assert.strictEqual(profiles.routines().length, 2);
    });
  });

  suite('handleTestResult', () => {
    /** FILE is edited and shown; returns after emptying the recorded calls. */
    function editedFile(): void {
      window.activeTextEditor = editorAt(FILE, 0);
      window.visibleTextEditors = [window.activeTextEditor];
      refocus(deps);
      documentEdited(deps, FILE);
      calls.length = 0;
      status.length = 0;
      contexts.length = 0;
    }
    const isStale = () => !dm.markStale(FILE);

    test('a result goes to the status bar and the log, repaints, and sets hasResults', () => {
      window.activeTextEditor = editorAt(FILE, 0);
      window.visibleTextEditors = [window.activeTextEditor];
      handleTestResult(deps, testResult(), testApp, dm.stamp());
      assert.deepStrictEqual(status, ['result', 'focus a']);
      assert.deepStrictEqual(log, ['result of MainApp.Test']);
      assert.strictEqual(paints(), 1);
      assert.deepStrictEqual(contexts, [['alchemist.hasIterationData', true], ['alchemist.hasResults', true]]);
    });

    test('a result with no app is logged as tests', () => {
      handleTestResult(deps, testResult(), undefined, dm.stamp());
      assert.deepStrictEqual(log, ['result of tests']);
    });

    test('a result of the file\'s app that started after the edit ends the dimming', () => {
      editedFile();
      handleTestResult(deps, testResult(), mainApp, dm.stamp());
      assert.deepStrictEqual(colors(), [undefined, undefined]);
      assert.strictEqual(isStale(), false);
    });

    test('so does a result of an app that depends on the file\'s app', () => {
      editedFile();
      handleTestResult(deps, testResult(), testApp, dm.stamp());
      assert.deepStrictEqual(colors(), [undefined, undefined]);
    });

    test('a result that did not compile does not, and its errors go to the Problems view', () => {
      editedFile();
      const shown: string[] = [];
      const problems = { set: (uri: any, diagnostics: any) => { shown.push(`${uri.fsPath}: ${diagnostics.map((d: any) => d.message).join()}`); } };
      const compileErrors = [{ file: FILE, line: 2, column: 1, message: 'no' }];
      handleTestResult({ ...deps, problems }, testResult({ compileErrors, exitCode: 3 }), mainApp, dm.stamp());
      assert.deepStrictEqual(shown, [`${FILE}: no`]);
      assert.strictEqual(isStale(), true);
    });

    test('a cancelled result does not', () => {
      editedFile();
      handleTestResult(deps, testResult({ cancelled: true }), mainApp, dm.stamp());
      assert.deepStrictEqual(colors(), ['disabledForeground', 'disabledForeground']);
      assert.strictEqual(isStale(), true);
    });

    test('a run that failed before any test ran does not: the old values stay dimmed', () => {
      editedFile();
      handleTestResult(deps, testResult({ summary: undefined, exitCode: 1, stderrOutput: ['error AL0118'] }), mainApp, dm.stamp());
      assert.deepStrictEqual(colors(), ['disabledForeground', 'disabledForeground']);
      assert.strictEqual(isStale(), true);
    });

    test('a result of an unrelated app does not', () => {
      editedFile();
      handleTestResult(deps, testResult(), unrelatedApp, dm.stamp());
      assert.deepStrictEqual(colors(), ['disabledForeground', 'disabledForeground']);
    });

    test('a result with no app does not', () => {
      editedFile();
      handleTestResult(deps, testResult(), undefined, dm.stamp());
      assert.strictEqual(isStale(), true);
    });

    test('a result of a run that started before the edit does not', () => {
      const startedAt = dm.stamp();
      editedFile();
      handleTestResult(deps, testResult(), mainApp, startedAt);
      assert.deepStrictEqual(colors(), ['disabledForeground', 'disabledForeground']);
    });

    test('a result of a run that started while the file had unsaved edits does not', () => {
      editedFile();
      handleTestResult(deps, testResult(), mainApp, dm.stamp(), [FILE]);
      assert.deepStrictEqual(colors(), ['disabledForeground', 'disabledForeground']);
      assert.strictEqual(isStale(), true);
    });

    test('unsavedAlFiles: the AL documents with unsaved edits', () => {
      const doc = (fsPath: string, isDirty: boolean, languageId = 'al') => ({ uri: { fsPath }, isDirty, languageId });
      assert.deepStrictEqual(unsavedAlFiles([doc('a.al', true), doc('b.al', false), doc('c.json', true, 'json')]), ['a.al']);
    });

    suite('nothing affected', () => {
      let flashes: Array<[string, number]>;
      const original = vscode.window.setStatusBarMessage;
      setup(() => {
        flashes = [];
        (vscode.window as any).setStatusBarMessage = (text: string, ms: number) => { flashes.push([text, ms]); return { dispose() { /* mock */ } }; };
      });
      teardown(() => { (vscode.window as any).setStatusBarMessage = original; });

      test('the note goes to the log and to the status bar for 3 s; the results stay', () => {
        const before = dm.getBuckets();
        handleTestResult(deps, nothingAffected(), mainApp, dm.stamp());
        const note = 'No test is affected by this change: 4 not run again.';
        assert.deepStrictEqual(log, [note]);
        assert.deepStrictEqual(flashes, [[note, 3000]]);
        assert.deepStrictEqual(status, [], 'the last result stays in the status bar');
        assert.deepStrictEqual(dm.getBuckets(), before);
        assert.deepStrictEqual(contexts, []);
        assert.strictEqual(calls.length, 0, 'nothing to repaint');
      });

      test('it ends the dimming, and repaints for that only', () => {
        editedFile();
        handleTestResult(deps, nothingAffected(), mainApp, dm.stamp());
        assert.strictEqual(paints(), 1);
        assert.deepStrictEqual(colors(), [undefined, undefined]);
        assert.deepStrictEqual(lastTexts(calls, (dm as any).capturedValueDecorationType), ['  x = 1'], 'the old values, no longer dimmed');
      });

      test('cancelled, it does not end the dimming', () => {
        editedFile();
        handleTestResult(deps, { ...nothingAffected(), cancelled: true }, mainApp, dm.stamp());
        assert.strictEqual(calls.length, 0);
        assert.strictEqual(isStale(), true);
      });
    });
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
    store.setIteration('0', 1);
    store.setIteration('inner', 3);
    paintLoop(deps, 'inner');
    assert.deepStrictEqual(painted, [['step', FILE, 3, ['x'], { start: 4, end: 4 }]]);
  });

  test('a repaint keeps the loop stepped last, not the first of the file', () => {
    deps.window.visibleTextEditors = [editor(FILE)];
    store.setIteration('0', 1);
    store.setIteration('inner', 3);
    paintVisibleEditors(deps);
    assert.deepStrictEqual(painted, [['step', FILE, 3, [], { start: 4, end: 4 }]]);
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

suite('Show Record Timeline', () => {
  let dm: DecorationManager;
  let window: { activeTextEditor: any; visibleTextEditors: any[] };
  let shows: Array<[string, string | undefined, boolean]>;
  let host: RecordsHost;
  const records = (name: string) => ({ name, recordEvents: [] });
  /** An AL editor on the tests file with the cursor on a 0-based line. */
  const cursorAt = (line: number) => {
    const editor = fakeEditor(TESTS, []);
    editor.selection = { active: { line, character: 0 } };
    return editor;
  };

  setup(() => {
    dm = new DecorationManager(__dirname);
    window = { activeTextEditor: undefined, visibleTextEditors: [] };
    shows = [];
    host = {
      deps: { manager: dm, tests: () => [{ id: 'a', file: TESTS, line: 4 }, { id: 'b', file: TESTS, line: 12 }, { id: 'c', file: TESTS, line: 20 }], window },
      panel: {
        isOpen: true,
        show: (test, capable) => { shows.push(['show', test?.name, capable]); },
        update: (test, capable) => { shows.push(['update', test?.name, capable]); },
      },
      capable: async () => true,
    };
    dm.setTestValues(makeBucket({ id: 'a', records: records('A') }));
    dm.setTestValues(makeBucket({ id: 'b', records: records('B'), failed: true }));
  });
  teardown(() => dm.dispose());

  test('the test the cursor is in', () => {
    window.activeTextEditor = cursorAt(6);
    assert.strictEqual(recordsBucket(host.deps)?.id, 'a');
  });

  test('else the first failing test: with the cursor in no test, in a test that did not run, or with no AL editor', () => {
    assert.strictEqual(recordsBucket(host.deps)?.id, 'b');
    window.activeTextEditor = cursorAt(1);
    assert.strictEqual(recordsBucket(host.deps)?.id, 'b');
    window.activeTextEditor = cursorAt(22);
    assert.strictEqual(recordsBucket(host.deps)?.id, 'b');
  });

  test('else the focused test, and none with no results', () => {
    dm.setTestValues(makeBucket({ id: 'b', records: records('B') }));
    assert.strictEqual(recordsBucket(host.deps), undefined);
    dm.setFocusedTest('a');
    assert.strictEqual(recordsBucket(host.deps)?.id, 'a');
    dm.clearAll();
    assert.strictEqual(recordsBucket(host.deps), undefined);
  });

  test('the command shows the picked test and says whether the runner has record events', async () => {
    window.activeTextEditor = cursorAt(6);
    await showRecords(host);
    host.capable = async () => false;
    await showRecords(host);
    assert.deepStrictEqual(shows, [['show', 'A', true], ['show', 'A', false]]);
  });

  test('with no results the command opens the panel on no test', async () => {
    dm.clearAll();
    await showRecords(host);
    assert.deepStrictEqual(shows, [['show', undefined, true]]);
  });

  test('a new run updates the open panel with the test it shows, wherever the cursor is now', async () => {
    window.activeTextEditor = cursorAt(6);
    await showRecords(host);
    window.activeTextEditor = cursorAt(14);
    dm.setTestValues(makeBucket({ id: 'a', records: records('A again') }));
    await showRecords(host, true);
    assert.deepStrictEqual(shows[1], ['update', 'A again', true]);
  });

  test('a new run picks a test when the panel shows none or its test is gone', async () => {
    dm.clearAll();
    await showRecords(host);
    dm.setTestValues(makeBucket({ id: 'b', records: records('B'), failed: true }));
    await showRecords(host, true);
    assert.deepStrictEqual(shows[1], ['update', 'B', true]);
    dm.clearAll();
    dm.setTestValues(makeBucket({ id: 'a', records: records('A') }));
    dm.setFocusedTest('a');
    await showRecords(host, true);
    assert.deepStrictEqual(shows[2], ['update', 'A', true]);
  });

  test('a new run with the panel closed does nothing, and does not ask the runner', async () => {
    (host.panel as any).isOpen = false;
    host.capable = async () => { throw new Error('asked'); };
    await showRecords(host, true);
    assert.deepStrictEqual(shows, []);
  });
});
