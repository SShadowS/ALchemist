import * as vscode from 'vscode';
import * as path from 'path';
import { RunnerLocator, INSTALL_GUIDE_URL, untestedNote } from './runner/runnerLocator';
import { ServerProcess } from './execution/serverProcess';
import { ServerExecutionEngine } from './execution/serverExecutionEngine';
import { ExecutionEngine } from './execution/executionEngine';
import { DecorationManager } from './editor/decorations';
import { CoverageHoverProvider } from './editor/hoverProvider';
import { AlchemistDebugAdapterFactory, ALCHEMIST_DEBUG_TYPE } from './debug/debugAdapterFactory';
import { AlchemistOutputChannel } from './output/outputChannel';
import { StatusBarManager, RunMode, menuItems, COMPILE_ERROR_EXIT } from './output/statusBar';
import { LatestRun } from './testing/latestRun';
import { ExecutionResult } from './runner/outputParser';
import { showCompileErrors, showScratchCompileErrors, ProblemSink } from './output/compileProblems';
import { AlApp } from './workspace/types';
import { ScratchManager, isScratchFile, scratchAppFor, scratchRequest } from './scratch/scratchManager';
import { ScratchAppLens } from './scratch/scratchAppLens';
import { AlchemistTestController } from './testing/testController';
import { testAtCursor, pickFocusedTest, focusChoices, DeclaredTest } from './editor/focus';
import { IterationStore } from './iteration/iterationStore';
import { IterationCodeLensProvider } from './iteration/iterationCodeLensProvider';
import { registerIterationCommands, targetLoopId } from './iteration/iterationCommands';
import { IterationTablePanel } from './iteration/iterationTablePanel';
import { findEditorsForLoopSourceFile, pathsEqual } from './iteration/iterationViewSync';
import { WorkspaceModel, bindWorkspaceModelToVsCode, FILE_WATCH_DEBOUNCE_MS } from './workspace/workspaceModel';
import { planRun, RunPlan, SaveScope, saveScope } from './testing/saveRouting';
import { openProfiles, resetProfileDir } from './profile/profileFiles';
import { ProfileStore, RecordOpsCodeLensProvider, RecordOpsHoverProvider, recordOpItems } from './profile/recordOps';

/** Asks once per workspace, after the first save that ran tests, whether run on save stays on. Not when it is off. */
export async function askRunOnSaveOnce(
  memento: Pick<vscode.Memento, 'get' | 'update'>,
  readScope: () => SaveScope,
  ask: (question: string, ...answers: string[]) => Thenable<string | undefined>,
  writeOff: () => Thenable<void>,
): Promise<void> {
  const ASKED = 'alchemist.runOnSaveAsked';
  if (readScope() === 'off' || memento.get(ASKED)) { return; }
  await memento.update(ASKED, true);
  const answer = await ask('ALchemist runs the affected tests when you save. Keep it on in this workspace?', 'Keep on', 'Turn off here');
  if (answer !== 'Turn off here') { return; }
  try {
    await writeOff();
  } catch (err: any) {
    // With no folder open there are no workspace settings to write.
    vscode.window.showWarningMessage(`Run on save could not be turned off here: ${err.message}`);
  }
}

/** What to say when a save changed nothing any test depends on; undefined for every other result. */
export function nothingAffectedNote(result: ExecutionResult): string | undefined {
  const affected = result.summary?.affected;
  if (!affected || affected.ran !== 0) { return undefined; }
  const failing = affected.skippedFailing > 0 ? `, ${affected.skippedFailing} still failing from an earlier run` : '';
  return `No test is affected by this change: ${affected.skipped} not run again${failing}.`;
}

/** One scratch run through the run gate. The status bar says running only while the run owns the gate. */
export function runScratchGated(
  deps: {
    gate: Pick<LatestRun, 'request'>;
    engine: () => Promise<ExecutionEngine | undefined>;
    status: { setRunning(mode: RunMode): void; clearRunning(): void };
  },
  mode: RunMode,
  run: (engine: ExecutionEngine, token: vscode.CancellationToken) => Promise<void>,
): Promise<void> {
  return deps.gate.request(async token => {
    const engine = await deps.engine();
    if (!engine || token.isCancellationRequested) { return; }
    deps.status.setRunning(mode);
    // A newer scratch run or Stop: the runner ends a running `execute` at once.
    const sub = token.onCancellationRequested(() => { void engine.cancel().catch(() => {}); });
    try { await run(engine, token); } finally { sub.dispose(); deps.status.clearRunning(); }
  }, true);
}

/** How long a stopped run may take to end before the runner is killed. */
const STOP_GRACE_MS = 5000;

/** Stops the run after the current test. A test that outlasts `graceMs` gets the runner restarted. */
export async function stopRun(deps: {
  gate: { cancelCurrent(): void };
  engine: ExecutionEngine | undefined;
  graceMs: number;
  restart: () => void;
  notify: (message: string) => void;
  status: { setStopping(): void };
}): Promise<void> {
  const { engine } = deps;
  if (!engine) { return; }
  deps.gate.cancelCurrent();
  deps.status.setStopping();
  if (await engine.stop(deps.graceMs)) { return; }
  await engine.dispose();
  deps.restart();
  deps.notify('The test did not stop. AL Runner was restarted, so the next run compiles again (about a minute).');
}

/** Looks the runner up and builds its engine. With no runner the status bar and one message say why. Returns that reason. */
export async function startRunner(host: {
  locate: () => Promise<string>;
  /** Builds the engine of a runner path; undefined drops the engine there is. */
  setEngine: (runnerPath: string | undefined) => void;
  status: { setRunnerMissing(reason: string | undefined): void };
  notify: (reason: string) => void;
}): Promise<string | undefined> {
  host.setEngine(undefined);
  try {
    host.setEngine(await host.locate());
    host.status.setRunnerMissing(undefined);
    return undefined;
  } catch (err: any) {
    host.status.setRunnerMissing(err.message);
    host.notify(err.message);
    return err.message;
  }
}

/** What `refocus` reads and drives. */
export interface RefocusDeps {
  manager: Pick<DecorationManager,
    'getBuckets' | 'getFocusedTest' | 'setFocusedTest' | 'paint' | 'applyIterationView' | 'markStale' | 'clearStale' | 'clearAll' | 'hasResults'>;
  /** Every test declaration, with the id of its test item. */
  tests: () => Iterable<DeclaredTest & { id: string }>;
  window: { activeTextEditor: vscode.TextEditor | undefined; visibleTextEditors: readonly vscode.TextEditor[] };
  iterationStore: IterationStore;
  setContext: (key: string, value: boolean) => void;
  status: Pick<StatusBarManager, 'setFocus' | 'setResult' | 'clearResult'>;
  /** The cursor test when `Focus Test...` set the focus: until the cursor enters another test, that focus stays. */
  held?: { cursorTestId: string | undefined };
  /** The record operations of the last profile run. */
  profileStore?: Pick<ProfileStore, 'clear' | 'dropFile'>;
}

/** What a test result needs on top of that. */
export interface ResultDeps extends RefocusDeps {
  log: Pick<AlchemistOutputChannel, 'appendLine' | 'displayResult'>;
  model: Pick<WorkspaceModel, 'getDependencies'>;
  /** The Problems view. A run empties it when it starts. */
  problems?: Pick<ProblemSink, 'set'>;
}

type PaintDeps = Pick<RefocusDeps, 'manager' | 'window' | 'iterationStore' | 'profileStore'>;

/** Paints one editor: the stepped loop of its file when there is one, else the All view. `steppedId` is the loop that was just stepped: it wins, and its changed values flash. */
function paintEditor(deps: PaintDeps, editor: vscode.TextEditor, steppedId?: string): void {
  const store = deps.iterationStore;
  // ponytail: one stepped loop per file is painted. With two stepped in one file the other reads as All until it is stepped again; compose both when nested stepping matters.
  const stepped = store.getLoops().filter(l => l.currentIteration > 0 && pathsEqual(l.sourceFile, editor.document.uri.fsPath));
  const loop = stepped.find(l => l.loopId === steppedId) ?? stepped[0];
  if (!loop) { deps.manager.paint(editor); return; }
  deps.manager.applyIterationView(
    editor,
    store.getStep(loop.loopId, loop.currentIteration),
    loop.loopId === steppedId ? store.getChangedValues(loop.loopId, loop.currentIteration) : [],
    { start: loop.loopLine, end: loop.loopEndLine },
  );
}

/** Repaints every visible AL editor. */
export function paintVisibleEditors(deps: PaintDeps): void {
  for (const editor of deps.window.visibleTextEditors) {
    if (editor.document.languageId === 'al') { paintEditor(deps, editor); }
  }
}

/** A loop was stepped or went back to All: repaints every visible editor that shows its file, whatever editor is active. */
export function paintLoop(deps: PaintDeps, loopId: string): void {
  const loop = deps.iterationStore.getLoops().find(l => l.loopId === loopId);
  if (!loop) { return; }
  for (const editor of findEditorsForLoopSourceFile(deps.window.visibleTextEditors, loop.sourceFile)) {
    paintEditor(deps, editor, loopId);
  }
}

/** The active editor when it shows AL, and the test its cursor is in. */
function cursorTest(deps: RefocusDeps): { al: vscode.TextEditor | undefined; id: string | undefined } {
  const editor = deps.window.activeTextEditor;
  const al = editor?.document.languageId === 'al' ? editor : undefined;
  return { al, id: al && testAtCursor(deps.tests(), al.document.uri.fsPath, al.selection.active.line)?.id };
}

/** Works out the focused test from the active editor. Only when it changed (or `force`: a result landed) repaints and reloads its loops. */
export function refocus(deps: RefocusDeps, force = false): void {
  const { manager } = deps;
  const { al, id } = cursorTest(deps);
  if (!al && !force) { return; }
  if (al && deps.held?.cursorTestId !== id) { deps.held = undefined; }
  const next = al ? pickFocusedTest({
    cursorTestId: deps.held ? undefined : id,
    currentId: manager.getFocusedTest(),
    buckets: manager.getBuckets(),
    activeFile: al.document.uri.fsPath,
  }) : manager.getFocusedTest();
  setFocus(deps, next, force);
}

/** `Focus Test...` picked a test. The cursor rule wins again once the cursor enters another test. */
export function focusOn(deps: RefocusDeps, id: string): void {
  deps.held = { cursorTestId: cursorTest(deps).id };
  setFocus(deps, id, false);
}

/** Focuses `next`. Only when that is a change (or `force`) reloads its loops, repaints and names it in the status bar. */
function setFocus(deps: RefocusDeps, next: string | undefined, force: boolean): void {
  const { manager, iterationStore } = deps;
  if (!manager.setFocusedTest(next) && !force) { return; }

  // The loops first: the paint reads them, and a new focus starts at All.
  // ponytail: one loop store, so a focus change drops the loops of a scratch run until it runs again.
  const bucket = manager.getBuckets().find(b => b.id === next);
  if (bucket?.loops.length) { iterationStore.load(bucket.loops, bucket.appPath); } else { iterationStore.clear(); }
  paintVisibleEditors(deps);
  deps.status.setFocus(bucket?.label);
  deps.setContext('alchemist.hasIterationData', iterationStore.getLoops().some(l => iterationStore.isNavigable(l.loopId)));
}

/** `Focus Test...`: picks one of the tests that reached the active file. */
export async function focusTestCommand(deps: RefocusDeps): Promise<void> {
  const choices = focusChoices(deps.manager.getBuckets(), deps.window.activeTextEditor?.document.uri.fsPath);
  if (choices.length === 0) {
    vscode.window.showInformationMessage('No test reached this file in the last run.');
    return;
  }
  const pick = await vscode.window.showQuickPick(
    choices.map(b => ({ label: b.label, description: `${b.failed ? 'failed, ' : ''}${path.basename(b.declaration.file)}`, id: b.id })),
    { placeHolder: 'Show the inline values of which test?' },
  );
  if (pick) { focusOn(deps, pick.id); }
}

/** Clear Results: no values, no loops and no focus until the next run. */
export function clearResults(deps: RefocusDeps): void {
  deps.manager.clearAll();
  deps.iterationStore.clear();
  deps.profileStore?.clear();
  deps.held = undefined;
  deps.setContext('alchemist.hasResults', false);
  deps.setContext('alchemist.hasIterationData', false);
  deps.status.clearResult();
}

/** A document was edited: its profile routines go, and on the first edit since its last run its inline text is repainted dimmed. */
export function documentEdited(deps: PaintDeps, filePath: string): void {
  deps.profileStore?.dropFile(filePath);
  if (!deps.manager.markStale(filePath)) { return; }
  for (const editor of findEditorsForLoopSourceFile(deps.window.visibleTextEditors, filePath)) {
    paintEditor(deps, editor);
  }
}

/** One app's test result of a run that started at `startedAt`. The controller has already handed its value buckets to the decoration manager. */
export function handleTestResult(deps: ResultDeps, result: ExecutionResult, app: AlApp | undefined, startedAt: number): void {
  // The run compiled the app and the apps it depends on, so an edit in any of them from before the run is in it.
  const folders = app ? [app.path, ...deps.model.getDependencies(app.id).map(a => a.path)] : [];
  // A run that failed before any test ran left the old values in place: they stay stale.
  if (result.compileErrors && deps.problems) { showCompileErrors(deps.problems, result.compileErrors); }
  // So did a run that did not compile.
  const fresh = !result.cancelled && !result.compileErrors && result.summary !== undefined && deps.manager.clearStale(startedAt, folders);
  const note = nothingAffectedNote(result);
  if (note) {
    // The last results stay on screen: this run has no values and no coverage to show.
    // ponytail: they count as fresh again, though a comment-only edit can leave values a line off until the next full run.
    deps.log.appendLine(note);
    vscode.window.setStatusBarMessage(note, 3000);
    if (fresh) { paintVisibleEditors(deps); }
    return;
  }
  deps.status.setResult(result);
  deps.log.displayResult(result, app?.name ?? 'tests');
  refocus(deps, true);
  deps.setContext('alchemist.hasResults', deps.manager.hasResults());
}

/** One app's result of a profile run: counts and log only. The values and dimming of the last normal run stay as they are. */
export function handleProfileResult(deps: Pick<ResultDeps, 'status' | 'log' | 'problems'>, result: ExecutionResult, app: AlApp | undefined): void {
  if (result.compileErrors && deps.problems) { showCompileErrors(deps.problems, result.compileErrors); }
  deps.status.setResult(result);
  deps.log.displayResult(result, app?.name ?? 'tests');
}

let runnerManager: RunnerLocator;
let serverProcess: ServerProcess | undefined;
let executionEngine: ExecutionEngine | undefined;
let executionEngineReady: Promise<void> = Promise.resolve();
let decorationManager: DecorationManager;
let outputChannel: AlchemistOutputChannel;
let statusBar: StatusBarManager;
let problems: vscode.DiagnosticCollection;
let scratchManager: ScratchManager;
let testController: AlchemistTestController;
let iterationStore: IterationStore;
let iterationTablePanel: IterationTablePanel;
let profileStore: ProfileStore;
let workspaceModel: WorkspaceModel;
let modelBinding: { dispose(): void } | undefined;
let treeRefreshTimer: NodeJS.Timeout | undefined;
let typedRunTimer: NodeJS.Timeout | undefined;
/** The pause in typing after which a scratch file runs. */
const TYPED_RUN_DELAY_MS = 400;
let modelChangeUnsub: (() => void) | undefined;

/** Why there is no engine, as the runner lookup put it. */
let runnerMissingReason: string | undefined;
/** The stamp of the test run that is on: edits after it are not in its results. */
let runStartedAt = 0;

/** The engine once the runner lookup has ended. With no runner: undefined, and the reason is shown unless `quiet`. */
async function readyEngine(quiet = false): Promise<ExecutionEngine | undefined> {
  await executionEngineReady;
  if (!executionEngine && !quiet) {
    vscode.window.showErrorMessage(runnerMissingReason ?? 'ALchemist: AL Runner is not available.');
  }
  return executionEngine;
}

/**
 * Test-only hook surface. Activated via the `ALCHEMIST_TEST_HOOKS=1` env var
 * (set by `runIntegrationTests.ts` when running under @vscode/test-electron).
 * Production builds return `undefined` from `activate` and these hooks are
 * inert. Do NOT consume from production code or other extensions.
 */
export interface TestHooks {
  getDecorationManager(): DecorationManager;
  getWorkspaceModel(): WorkspaceModel;
  getStatusBar(): StatusBarManager;
  /** Resolves once `executionEngineReady` has settled (engine spawned or failed). */
  awaitEngineReady(): Promise<void>;
  /** Runs every test of one app through the test controller, as Run All does. */
  runApp(appId: string): Promise<void>;
  /** Profiles every test of one app, as Profile Tests on its item does. */
  profileApp(appId: string): Promise<void>;
  getTestController(): AlchemistTestController;
  getProfileStore(): ProfileStore;
  /** What the runner says it knows; empty with no runner. */
  capabilities(): Promise<ReadonlySet<string>>;
}

export async function activate(context: vscode.ExtensionContext): Promise<TestHooks | undefined> {

  try {
    // Initialize runtime infra first
    runnerManager = new RunnerLocator(() =>
      vscode.workspace.getConfiguration('alchemist').get<string>('alRunnerPath', '')
      || process.env.ALCHEMIST_RUNNER_PATH
      || '');
    decorationManager = new DecorationManager(context.extensionPath);
    const extVersion = (context.extension?.packageJSON?.version as string | undefined) ?? 'unknown';
    outputChannel = new AlchemistOutputChannel(extVersion);
    console.log(`ALchemist v${extVersion} activating from ${context.extensionPath}`);
    statusBar = new StatusBarManager();
    problems = vscode.languages.createDiagnosticCollection('alchemist');
    context.subscriptions.push(problems);
    scratchManager = new ScratchManager(context.globalStorageUri.fsPath, context.globalState);
    iterationStore = new IterationStore();
    iterationTablePanel = new IterationTablePanel(iterationStore, context.extensionUri);
    profileStore = new ProfileStore(line => outputChannel.appendLine(line));

    // Build workspace model from all folders, THEN test controller that depends on it
    const folderPaths = (vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath);
    workspaceModel = new WorkspaceModel(folderPaths, msg => outputChannel.appendLine(msg));
    await workspaceModel.scan();
    modelBinding = bindWorkspaceModelToVsCode(workspaceModel, vscode);

    // testController uses a lazy getter so it can be constructed before the engine is ready
    testController = new AlchemistTestController(() => readyEngine(true), workspaceModel, {
      onRunStart: () => {
        void vscode.commands.executeCommand('setContext', 'alchemist.running', true);
        runStartedAt = decorationManager.stamp();
        problems.clear();
        statusBar.setRunning('test');
      },
      onProgress: done => statusBar.setProgress(done),
      onPhase: phase => statusBar.setPhase(phase),
      onResult: (result, app, profiled) => profiled
        ? handleProfileResult(refocusDeps, result, app)
        : handleTestResult(refocusDeps, result, app, runStartedAt),
      // The files of the last profile run, opened as they are, and their record operations read.
      onProfiles: files => {
        profileStore.load(files);
        void openProfiles({
          executeCommand: (command, ...args) => vscode.commands.executeCommand(command, ...args),
          showInformationMessage: (message, ...items) => vscode.window.showInformationMessage(message, ...items),
          showWarningMessage: message => vscode.window.showWarningMessage(message),
        }, files);
      },
      onRunEnd: () => {
        void vscode.commands.executeCommand('setContext', 'alchemist.running', false);
        statusBar.clearRunning();
      },
    }, {
      tdd: () => vscode.workspace.getConfiguration('alchemist').get<boolean>('tddMode', false),
      // No wait for the runner lookup: with no engine yet the scan is the tree.
      listTests: appPath => executionEngine?.listTests([appPath]) ?? Promise.resolve(undefined),
      // Per workspace, so two windows do not empty each other's folder.
      // The old files go, so the routines read from them go too.
      profileDir: () => { profileStore.clear(); return resetProfileDir(path.join((context.storageUri ?? context.globalStorageUri).fsPath, 'profiles')); },
    });
    testController.setDecorationManager(decorationManager);
  } catch (err: any) {
    console.error('ALchemist: failed to initialize components:', err);
    vscode.window.showErrorMessage(`ALchemist failed to initialize: ${err.message}`);
    return;
  }

  const openInstallGuide = () => { void vscode.env.openExternal(vscode.Uri.parse(INSTALL_GUIDE_URL)); };

  /** Finds the runner and builds its engine: at activation, after a kill, and from `Find AL Runner Again`. Runs wait for it. */
  function findRunner(): Promise<void> {
    executionEngineReady = startRunner({
      locate: () => runnerManager.locate(),
      setEngine: (runnerPath) => {
        serverProcess = runnerPath ? new ServerProcess({ runnerPath }) : undefined;
        executionEngine = serverProcess && new ServerExecutionEngine(serverProcess);
      },
      status: statusBar,
      notify: (reason) => {
        void vscode.window.showErrorMessage(reason, 'Open install guide').then((action) => { if (action) { openInstallGuide(); } });
      },
    }).then((reason) => {
      runnerMissingReason = reason;
      // A runner newer than the tested one: said once in the log and in the tooltip, never in a dialog.
      const note = reason === undefined ? untestedNote(runnerManager.getVersion()) : undefined;
      statusBar.setRunnerNote(note);
      if (note) { outputChannel.appendLine(note); }
      // The runner's list replaces the scan once there is an engine to ask.
      if (reason === undefined) { void testController.refreshTestsFromModel(workspaceModel); }
    });
    return executionEngineReady;
  }

  // Not awaited: the commands register while the lookup runs.
  void findRunner();

  // Initial populate of Test Explorer
  await testController.refreshTestsFromModel(workspaceModel);

  // A new app choice reruns the scratch file as it was last saved.
  const scratchAppLens = new ScratchAppLens(scratchManager, () => workspaceModel.getApps(), filePath => runScratch(filePath));

  // Refresh on app.json changes
  modelChangeUnsub = workspaceModel.onDidChange(() => {
    void testController.refreshTestsFromModel(workspaceModel);
    scratchAppLens.refresh();
  });

  /** Runs the tests of the given apps through the Test Explorer's own run, so a save streams like a click. False when there is no runner. */
  async function runViaController(appIds: string[], opts: { affectedOnly?: boolean; quiet?: boolean } = {}): Promise<boolean> {
    if (!(await readyEngine(opts.quiet))) { return false; }
    await testController.runApps(appIds, { affectedOnly: opts.affectedOnly });
    return true;
  }

  /** The run-on-save setting. A scratch file runs on every save unless it is off. */
  const readScope = () => saveScope(vscode.workspace.getConfiguration('alchemist'));

  /** Runs a plan that needs no save first. A save is `quiet`: it says nothing when there is no runner. True when it ran tests. */
  async function runPlan(plan: RunPlan, doc: vscode.TextDocument, quiet: boolean): Promise<boolean> {
    if (plan.kind === 'scratch') {
      await runScratch(doc.uri.fsPath, quiet);
    } else if (plan.kind === 'tests') {
      // The controller hands each app's result to handleResult.
      return runViaController(plan.appIds, { affectedOnly: plan.affectedOnly, quiet });
    }
    return false;
  }

  /** Runs a scratch file, alone or against the app picked in its lens: `text` (the unsaved buffer), else as it is on disk. */
  async function runScratch(filePath: string, quiet = false, text?: string): Promise<void> {
    const app = scratchAppFor(workspaceModel.getApps(), scratchManager.getAppId(filePath));
    await runScratchGated(
      { gate: testController.gate, engine: () => readyEngine(quiet), status: statusBar },
      app ? 'scratch-project' : 'scratch-standalone',
      async (eng, token) => {
        // The app and the apps it depends on, as a test run of it passes them.
        const deps = app ? workspaceModel.getDependencies(app.id).map(a => a.path) : [];
        const startedAt = decorationManager.stamp();
        const result = await eng.executeScratch(scratchRequest(filePath, app && deps.length === 0 ? [app.path] : deps, text));
        // A newer run replaced this one: its result is the one to show.
        // Only a typed run passes the buffer.
        if (!token.isCancellationRequested) { handleScratchResult(result, filePath, startedAt, text !== undefined); }
      },
    );
  }

  const setContext = (key: string, value: boolean) => { void vscode.commands.executeCommand('setContext', key, value); };
  const refocusDeps: ResultDeps = {
    status: statusBar,
    log: outputChannel,
    model: workspaceModel,
    manager: decorationManager,
    tests: function* () {
      for (const [id, item] of testController.getTestItemsById()) {
        if (item.uri && item.range) { yield { id, file: item.uri.fsPath, line: item.range.start.line }; }
      }
    },
    window: vscode.window,
    iterationStore,
    setContext,
    problems,
    profileStore,
  };
  context.subscriptions.push(profileStore.onDidChange(() => setContext('alchemist.hasProfile', profileStore.routines().length > 0)));

  /** The test item at `line` of `file`, else every test item of the file. */
  function testsToProfile(file: string, line: number): vscode.TestItem[] {
    const items = testController.getTestItemsById();
    const atCursor = testAtCursor(refocusDeps.tests(), file, line);
    if (atCursor) { return [items.get(atCursor.id)!]; }
    return [...items.values()].filter(i => i.uri && pathsEqual(i.uri.fsPath, file));
  }

  /** A scratch result belongs to the scratch file that ran, whatever editor is active now. */
  function handleScratchResult(result: ExecutionResult, filePath: string, startedAt: number, typed: boolean): void {
    statusBar.setResult(result, typed);
    outputChannel.displayResult(result, path.basename(filePath));
    showScratchCompileErrors(problems, filePath, result);
    // Code that does not compile ran nothing: the last values stay, dimmed.
    if (result.exitCode === COMPILE_ERROR_EXIT) { return; }
    const wsPath = path.dirname(filePath);
    decorationManager.setScratchResult(result, filePath, wsPath);
    // Its own run ends the dimming of a scratch file.
    decorationManager.clearStale(startedAt, [filePath]);
    // The loops first: the paint reads them.
    if (result.iterations.length > 0) { iterationStore.load(result.iterations, wsPath); } else { iterationStore.clear(); }
    paintVisibleEditors(refocusDeps);
    setContext('alchemist.hasIterationData', iterationStore.getLoops().some(l => iterationStore.isNavigable(l.loopId)));
    setContext('alchemist.hasResults', true);
  }

  /** The palette shows the scratch commands only in a scratch file. */
  const syncScratchContext = () => {
    const file = vscode.window.activeTextEditor?.document.uri.fsPath;
    setContext('alchemist.isScratchFile', !!file && isScratchFile(file, scratchManager.getScratchDir()));
  };
  syncScratchContext();

  context.subscriptions.push(
    // The first edit since the last run dims the inline text of that file. An event with no change is a save.
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.languageId !== 'al' || e.contentChanges.length === 0) { return; }
      const filePath = e.document.uri.fsPath;
      documentEdited(refocusDeps, filePath);
      // A scratch file runs as you type: the buffer, once the typing pauses.
      if (!isScratchFile(filePath, scratchManager.getScratchDir())) { return; }
      clearTimeout(typedRunTimer);
      if (!vscode.workspace.getConfiguration('alchemist').get<boolean>('scratchRunOnType', true)) { return; }
      typedRunTimer = setTimeout(() => {
        // Only a file an editor shows: a revert on close is an edit too, and VS Code keeps the closed document a while.
        if (vscode.window.visibleTextEditors.some(ed => ed.document === e.document)) { void runScratch(filePath, true, e.document.getText()); }
      }, TYPED_RUN_DELAY_MS);
    }),
    // A cursor move repaints only when it changes the focused test.
    vscode.window.onDidChangeTextEditorSelection((e) => {
      if (e.textEditor === vscode.window.activeTextEditor) { refocus(refocusDeps); }
    }),
    vscode.window.onDidChangeActiveTextEditor(() => { syncScratchContext(); refocus(refocusDeps); }),
    // An editor that just became visible has no decorations yet. A stepped loop stays stepped.
    vscode.window.onDidChangeVisibleTextEditors(() => paintVisibleEditors(refocusDeps)),
    // A step from a lens, a key or the table.
    iterationStore.onDidChange((event) => {
      if (event.kind !== 'iteration-changed' && event.kind !== 'show-all') { return; }
      try {
        paintLoop(refocusDeps, event.loopId);
      } catch (err) {
        console.error('ALchemist: iteration change error:', err);
      }
    }),
  );

  // --- On-save handler ---

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(async (doc) => {
      if (doc.languageId !== 'al') return;

      const filePath = doc.uri.fsPath;
      const scratch = isScratchFile(filePath, scratchManager.getScratchDir());
      // The save runs the same text now.
      if (scratch) { clearTimeout(typedRunTimer); }
      // 'affected': the runner works out which tests the change affects. 'all': every test, every time.
      const scope = readScope();
      if (scope === 'off') return;
      if (!(await runPlan(planRun(filePath, scratch, false, scope, workspaceModel), doc, true))) return;
      // The first save that ran tests in this workspace.
      void askRunOnSaveOnce(
        context.workspaceState,
        readScope,
        (question, ...answers) => vscode.window.showInformationMessage(question, ...answers),
        () => vscode.workspace.getConfiguration('alchemist').update('runOnSave', 'off', vscode.ConfigurationTarget.Workspace),
      );
    })
  );

  // Debounced tree refresh when any .al file is saved (catches new test procs added)
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.languageId !== 'al') return;
      if (treeRefreshTimer) clearTimeout(treeRefreshTimer);
      treeRefreshTimer = setTimeout(() => {
        treeRefreshTimer = undefined;
        void testController.refreshTestsFromModel(workspaceModel);
      }, FILE_WATCH_DEBOUNCE_MS);
    }),
  );

  // --- Commands ---

  context.subscriptions.push(
    vscode.commands.registerCommand('alchemist.newScratchFile', async () => {
      try {
        await scratchManager.newScratchFile(context.extensionPath);
      } catch (err: any) {
        console.error('ALchemist: newScratchFile failed:', err);
        vscode.window.showErrorMessage(`ALchemist: Failed to create scratch file: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand('alchemist.openScratchFile', () =>
      scratchManager.openScratchFile(context.extensionPath)
    ),
    vscode.commands.registerCommand('alchemist.selectScratchApp', (filePath?: string) =>
      scratchAppLens.select(filePath)
    ),
    vscode.commands.registerCommand('alchemist.deleteScratchFile', () =>
      scratchManager.deleteScratchFile()
    ),
    vscode.commands.registerCommand('alchemist.saveScratchAs', () =>
      scratchManager.saveScratchAs()
    ),
    vscode.commands.registerCommand('alchemist.runNow', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'al') {
        vscode.window.showWarningMessage('Open an AL file to run ALchemist.');
        return;
      }

      // Run Now does what a save does. With no runner it says why; a save does not.
      if (!(await readyEngine())) { return; }
      const doc = editor.document;
      const filePath = doc.uri.fsPath;
      const scratch = isScratchFile(filePath, scratchManager.getScratchDir());
      const plan = planRun(filePath, scratch, doc.isDirty, readScope(), workspaceModel);
      if (plan.kind === 'notInApp') {
        vscode.window.showInformationMessage('This file is not in an AL app.');
        return;
      }
      // Run on save is on: the save handler runs it, so there is one run and not two.
      if (plan.kind === 'saveFirst') { await doc.save(); return; }
      if (doc.isDirty && !(await doc.save())) { return; }
      await runPlan(plan, doc, false);
    }),
    // The test at the cursor, else every test of the active file.
    vscode.commands.registerCommand('alchemist.profileTest', async () => {
      if (!(await readyEngine())) { return; }
      const editor = vscode.window.activeTextEditor;
      const doc = editor?.document;
      const items = editor ? testsToProfile(editor.document.uri.fsPath, editor.selection.active.line) : [];
      if (items.length === 0) {
        vscode.window.showInformationMessage('Put the cursor in a test, or use Profile Tests in the Test Explorer.');
        return;
      }
      // A profile of unsaved text would not match the file.
      if (doc!.isDirty && !(await doc!.save())) { return; }
      await testController.profileTests(items);
    }),
    vscode.commands.registerCommand('alchemist.stopRun', () => stopRun({
      gate: testController.gate,
      engine: executionEngine,
      graceMs: STOP_GRACE_MS,
      restart: () => { void findRunner(); },
      notify: message => { void vscode.window.showWarningMessage(message); },
      status: statusBar,
    })),
    vscode.commands.registerCommand('alchemist.clearDecorations', () => clearResults(refocusDeps)),
    vscode.commands.registerCommand('alchemist.showRecordOperations', async () => {
      const items = recordOpItems(profileStore);
      if (items.length === 0) {
        vscode.window.showInformationMessage('No profile yet. Run Profile Tests in the Test Explorer first.');
        return;
      }
      const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Record operations of the last profile run, per routine' });
      if (!pick?.file) { return; }
      try {
        await vscode.window.showTextDocument(vscode.Uri.file(pick.file), { selection: new vscode.Range(pick.line, 0, pick.line, 0) });
      } catch {
        // Deleted or moved since the profile run.
        vscode.window.showWarningMessage(`${pick.file} cannot be opened.`);
      }
    }),
    vscode.commands.registerCommand('alchemist.focusTest', () => focusTestCommand(refocusDeps)),
    // The click on the status bar item.
    vscode.commands.registerCommand('alchemist.showMenu', async () => {
      const pick = await vscode.window.showQuickPick(
        menuItems({
          running: statusBar.running, runnerMissing: !!runnerMissingReason,
          hasResults: decorationManager.hasResults(), hasProfile: profileStore.routines().length > 0,
        }),
        { placeHolder: 'ALchemist' },
      );
      if (pick) { await vscode.commands.executeCommand(pick.command); }
    }),
    // Menu-only: shown while there is no runner.
    vscode.commands.registerCommand('alchemist.openInstallGuide', openInstallGuide),
    vscode.commands.registerCommand('alchemist.findRunner', findRunner),
    vscode.commands.registerCommand('alchemist.showLog', () => {
      outputChannel.show();
    }),
    vscode.commands.registerCommand('alchemist.runAll', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'al') {
        vscode.window.showWarningMessage('Open an AL file to run ALchemist.');
        return;
      }
      const filePath = editor.document.uri.fsPath;
      const owningApp = workspaceModel.getAppContaining(filePath);
      if (!owningApp) {
        vscode.window.showInformationMessage('This file is not in an AL app.');
        return;
      }
      // Every test of the app and of the apps that depend on it, affected or not.
      await runViaController(workspaceModel.getDependents(owningApp.id).map(a => a.id));
    })
  );

  // --- Iteration navigation ---

  registerIterationCommands(context, iterationStore);

  context.subscriptions.push(
    // The loop a lens named, else the loop of the active file at the cursor, else the first loop.
    vscode.commands.registerCommand('alchemist.iterationTable', (loopId?: string) => {
      const id = loopId ?? targetLoopId(iterationStore, vscode.window.activeTextEditor) ?? iterationStore.getLoops()[0]?.loopId;
      if (id) iterationTablePanel.show(id);
    })
  );

  // Rehydrate a table panel that VS Code restored across a window reload/restart.
  // Without this the restored tab is a dead blank webview (the content lives in
  // the ephemeral IterationStore, not persisted webview state).
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer('alchemistIterationTable', {
      deserializeWebviewPanel: async (panel) => { iterationTablePanel.restore(panel); },
    })
  );

  // The stepper: a lens on every loop that ran twice or more, in scratch files too.
  const codeLensProvider = new IterationCodeLensProvider(iterationStore);
  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider({ language: 'al' }, codeLensProvider),
    codeLensProvider,
    // Line 1 of a scratch file: the app it runs against.
    vscode.languages.registerCodeLensProvider({ language: 'al' }, scratchAppLens),
    scratchAppLens,
  );

  // --- Hover provider ---

  context.subscriptions.push(
    vscode.languages.registerHoverProvider('al', new CoverageHoverProvider(decorationManager, iterationStore)),
    // The record operations of the last profile run: a lens per routine and a hover beside the one above.
    vscode.languages.registerCodeLensProvider({ language: 'al' }, new RecordOpsCodeLensProvider(profileStore)),
    vscode.languages.registerHoverProvider('al', new RecordOpsHoverProvider(profileStore)),
  );

  // --- Debug adapter ---

  context.subscriptions.push(
    vscode.debug.registerDebugAdapterDescriptorFactory(
      ALCHEMIST_DEBUG_TYPE,
      new AlchemistDebugAdapterFactory(runnerManager),
    ),
  );

  // Push all disposables
  context.subscriptions.push(
    decorationManager,
    outputChannel,
    statusBar,
    testController,
    iterationTablePanel
  );

  // Test seam: only returned when running under @vscode/test-electron with ALCHEMIST_TEST_HOOKS=1.
  if (process.env.ALCHEMIST_TEST_HOOKS === '1') {
    return {
      getDecorationManager: () => decorationManager,
      getWorkspaceModel: () => workspaceModel,
      getStatusBar: () => statusBar,
      awaitEngineReady: () => executionEngineReady,
      runApp: async (appId) => { await runViaController([appId]); },
      profileApp: async (appId) => {
        const item = testController.getAppTestItem(appId);
        if (!item) { throw new Error(`No test item for app ${appId}`); }
        await testController.profileTests([item]);
      },
      getTestController: () => testController,
      getProfileStore: () => profileStore,
      capabilities: () => serverProcess?.capabilities() ?? Promise.resolve(new Set<string>()),
    };
  }
  return undefined;
}

export async function deactivate(): Promise<void> {
  modelBinding?.dispose();
  if (treeRefreshTimer) {
    clearTimeout(treeRefreshTimer);
    treeRefreshTimer = undefined;
  }
  modelChangeUnsub?.();
  await executionEngine?.dispose();
}
