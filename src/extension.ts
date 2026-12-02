import * as vscode from 'vscode';
import * as path from 'path';
import { RunnerLocator, INSTALL_GUIDE_URL } from './runner/runnerLocator';
import { ServerProcess } from './execution/serverProcess';
import { ServerExecutionEngine } from './execution/serverExecutionEngine';
import { ExecutionEngine } from './execution/executionEngine';
import { DecorationManager } from './editor/decorations';
import { CoverageHoverProvider } from './editor/hoverProvider';
import { AlchemistDebugAdapterFactory, ALCHEMIST_DEBUG_TYPE } from './debug/debugAdapterFactory';
import { AlchemistOutputChannel } from './output/outputChannel';
import { StatusBarManager } from './output/statusBar';
import { ScratchManager, isScratchFile, isProjectAware, resolveScratchProjectApp, prepareScratchApp } from './scratch/scratchManager';
import { AlchemistTestController } from './testing/testController';
import { testAtCursor, pickFocusedTest, DeclaredTest } from './editor/focus';
import { IterationStore } from './iteration/iterationStore';
import { IterationCodeLensProvider, IterationStepperDecoration } from './iteration/iterationCodeLensProvider';
import { registerIterationCommands, findLoopAtCursor } from './iteration/iterationCommands';
import { IterationTablePanel } from './iteration/iterationTablePanel';
import { findEditorsForLoopSourceFile } from './iteration/iterationViewSync';
import { WorkspaceModel, bindWorkspaceModelToVsCode, FILE_WATCH_DEBOUNCE_MS } from './workspace/workspaceModel';
import { planRun, RunPlan, SaveScope } from './testing/saveRouting';

/** What to say when a save changed nothing any test depends on; undefined for every other result. */
export function nothingAffectedNote(result: import('./runner/outputParser').ExecutionResult): string | undefined {
  const affected = result.summary?.affected;
  if (!affected || affected.ran !== 0) { return undefined; }
  const failing = affected.skippedFailing > 0 ? `, ${affected.skippedFailing} still failing from an earlier run` : '';
  return `No test is affected by this change: ${affected.skipped} not run again${failing}.`;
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

/** What `refocus` reads and drives. */
export interface RefocusDeps {
  manager: Pick<DecorationManager, 'getBuckets' | 'getFocusedTest' | 'setFocusedTest' | 'paint'>;
  /** Every test declaration, with the id of its test item. */
  tests: () => Iterable<DeclaredTest & { id: string }>;
  window: { activeTextEditor: vscode.TextEditor | undefined; visibleTextEditors: readonly vscode.TextEditor[] };
  iterationStore: IterationStore;
  setContext: (key: string, value: boolean) => void;
}

/** Repaints every visible AL editor. */
export function paintVisibleEditors(deps: Pick<RefocusDeps, 'manager' | 'window'>): void {
  for (const editor of deps.window.visibleTextEditors) {
    if (editor.document.languageId === 'al') { deps.manager.paint(editor); }
  }
}

/** Works out the focused test from the active editor. Only when it changed (or `force`: a result landed) repaints and reloads its loops. */
export function refocus(deps: RefocusDeps, force = false): void {
  const { manager, iterationStore } = deps;
  const editor = deps.window.activeTextEditor;
  const al = editor?.document.languageId === 'al' ? editor : undefined;
  if (!al && !force) { return; }
  const next = al ? pickFocusedTest({
    cursorTestId: testAtCursor(deps.tests(), al.document.uri.fsPath, al.selection.active.line)?.id,
    currentId: manager.getFocusedTest(),
    buckets: manager.getBuckets(),
    activeFile: al.document.uri.fsPath,
  }) : manager.getFocusedTest();
  if (!manager.setFocusedTest(next) && !force) { return; }

  paintVisibleEditors(deps);
  // ponytail: one loop store, so a focus change drops the loops of a scratch run until it runs again.
  const bucket = manager.getBuckets().find(b => b.id === next);
  if (bucket?.loops.length) { iterationStore.load(bucket.loops, bucket.appPath); } else { iterationStore.clear(); }
  deps.setContext('alchemist.hasIterationData', iterationStore.getLoops().some(l => iterationStore.isNavigable(l.loopId)));
}

let runnerManager: RunnerLocator;
let serverProcess: ServerProcess | undefined;
let executionEngine: ExecutionEngine | undefined;
let executionEngineReady: Promise<void> = Promise.resolve();
let decorationManager: DecorationManager;
let outputChannel: AlchemistOutputChannel;
let statusBar: StatusBarManager;
let scratchManager: ScratchManager;
let testController: AlchemistTestController;
let iterationStore: IterationStore;
let iterationTablePanel: IterationTablePanel;
let workspaceModel: WorkspaceModel;
let modelBinding: { dispose(): void } | undefined;
let treeRefreshTimer: NodeJS.Timeout | undefined;
let modelChangeUnsub: (() => void) | undefined;

/** Why there is no engine, as the runner lookup put it. */
let runnerMissingReason: string | undefined;

/** The engine once the runner lookup has ended. With no runner: undefined, and the reason is shown unless `quiet`. */
async function readyEngine(quiet = false): Promise<ExecutionEngine | undefined> {
  await executionEngineReady;
  if (!executionEngine && !quiet) {
    vscode.window.showErrorMessage(runnerMissingReason ?? 'ALchemist: AL Runner is not available.');
  }
  return executionEngine;
}

/** Runs `fn` with the engine, or returns undefined when there is none. A save passes `quiet`. */
async function withEngine<T>(fn: (engine: ExecutionEngine) => Promise<T>, quiet = false): Promise<T | undefined> {
  const engine = await readyEngine(quiet);
  return engine ? fn(engine) : undefined;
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
  /** Resolves once `executionEngineReady` has settled (engine spawned or failed). */
  awaitEngineReady(): Promise<void>;
  /** Runs every test of one app through the test controller, as Run All does. */
  runApp(appId: string): Promise<void>;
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
    scratchManager = new ScratchManager(context.globalStorageUri.fsPath);
    iterationStore = new IterationStore();
    iterationTablePanel = new IterationTablePanel(iterationStore, context.extensionUri);

    // Build workspace model from all folders, THEN test controller that depends on it
    const folderPaths = (vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath);
    workspaceModel = new WorkspaceModel(folderPaths, msg => outputChannel.appendLine(msg));
    await workspaceModel.scan();
    modelBinding = bindWorkspaceModelToVsCode(workspaceModel, vscode);

    // testController uses a lazy getter so it can be constructed before the engine is ready
    testController = new AlchemistTestController(() => readyEngine(true), workspaceModel, {
      onRunStart: () => {
        void vscode.commands.executeCommand('setContext', 'alchemist.running', true);
        statusBar.setRunning('test');
      },
      onResult: handleResult,
      onRunEnd: () => {
        void vscode.commands.executeCommand('setContext', 'alchemist.running', false);
        statusBar.clearRunning();
      },
    });
    testController.setDecorationManager(decorationManager);
  } catch (err: any) {
    console.error('ALchemist: failed to initialize components:', err);
    vscode.window.showErrorMessage(`ALchemist failed to initialize: ${err.message}`);
    return;
  }

  // Ensure AL.Runner is available (non-blocking — don't delay command registration).
  // Chain ServerProcess + engine construction once the runner path is known.
  executionEngineReady = runnerManager.locate()
    .then((runnerPath) => {
      serverProcess = new ServerProcess({ runnerPath });
      executionEngine = new ServerExecutionEngine(serverProcess);
    })
    .catch((err) => {
      console.error('ALchemist: no usable AL Runner:', err);
      runnerMissingReason = err.message;
      statusBar.setRunnerMissing(err.message);
      void vscode.window.showErrorMessage(err.message, 'Open install guide').then((action) => {
        if (action) { void vscode.env.openExternal(vscode.Uri.parse(INSTALL_GUIDE_URL)); }
      });
    });

  // Initial populate of Test Explorer
  await testController.refreshTestsFromModel(workspaceModel);

  // Refresh on app.json changes
  modelChangeUnsub = workspaceModel.onDidChange(() => {
    void testController.refreshTestsFromModel(workspaceModel);
  });

  /** Runs the tests of the given apps through the Test Explorer's own run, so a save streams like a click. */
  async function runViaController(appIds: string[], opts: { affectedOnly?: boolean; quiet?: boolean } = {}): Promise<void> {
    if (!(await readyEngine(opts.quiet))) { return; }
    await testController.runApps(appIds, { affectedOnly: opts.affectedOnly });
  }

  /** The run-on-save setting as one scope. A scratch file runs on every save unless run on save is off. */
  function saveScope(scratch: boolean): SaveScope {
    const config = vscode.workspace.getConfiguration('alchemist');
    if (!config.get<boolean>('runOnSave', true)) { return 'off'; }
    return scratch ? 'current' : config.get<SaveScope>('testRunOnSave', 'current');
  }

  /** Runs a plan that needs no save first. A save is `quiet`: it says nothing when there is no runner. */
  async function runPlan(plan: RunPlan, doc: vscode.TextDocument, quiet: boolean): Promise<void> {
    if (plan.kind === 'scratch') {
      await runScratch(doc.uri.fsPath, doc.getText(), quiet);
    } else if (plan.kind === 'tests') {
      // The controller hands each app's result to handleResult.
      await runViaController(plan.appIds, { affectedOnly: plan.affectedOnly, quiet });
    }
  }

  /** Runs a scratch file, alone or against the app a project-aware scratch file names. */
  async function runScratch(filePath: string, content: string, quiet = false): Promise<void> {
    let app: import('./workspace/types').AlApp | undefined;
    if (isProjectAware(content)) {
      const settingAppId = vscode.workspace.getConfiguration('alchemist').get<string>('scratchProjectAppId', '');
      const persistedAppId = context.globalState.get<string>(`alchemist.scratchApp.${filePath}`);
      const resolution = resolveScratchProjectApp(workspaceModel.getApps(), settingAppId || undefined, persistedAppId);
      if (resolution.mode === 'app') {
        app = resolution.app;
      } else if (resolution.mode === 'needsPrompt') {
        const pick = await vscode.window.showQuickPick(
          resolution.choices.map(c => ({ label: c.name, description: c.path, app: c })),
          { placeHolder: 'Select AL app context for this scratch file' },
        );
        if (!pick) { return; }
        await context.globalState.update(`alchemist.scratchApp.${filePath}`, pick.app.id);
        app = pick.app;
      }
    }
    const sourcePaths = prepareScratchApp(filePath, app);
    try {
      const result = await withEngine(eng => {
        statusBar.setRunning(app ? 'scratch-project' : 'scratch-standalone');
        return eng.executeScratch({ sourcePaths, captureValues: true, iterationTracking: true });
      }, quiet);
      if (result) { handleScratchResult(result, filePath); }
    } finally {
      statusBar.clearRunning();
    }
  }

  const setContext = (key: string, value: boolean) => { void vscode.commands.executeCommand('setContext', key, value); };
  const refocusDeps: RefocusDeps = {
    manager: decorationManager,
    tests: function* () {
      for (const [id, item] of testController.getTestItemsById()) {
        if (item.uri && item.range) { yield { id, file: item.uri.fsPath, line: item.range.start.line }; }
      }
    },
    window: vscode.window,
    iterationStore,
    setContext,
  };

  /** One app's test result. The controller has already handed its value buckets to the decoration manager. */
  function handleResult(result: import('./runner/outputParser').ExecutionResult, app?: import('./workspace/types').AlApp): void {
    const note = nothingAffectedNote(result);
    if (note) {
      // The last results stay on screen: this run has no values and no coverage to show.
      statusBar.setIdle();
      outputChannel.appendLine(note);
      return;
    }
    statusBar.setResult(result);
    outputChannel.displayResult(result, app?.name ?? 'tests');
    refocus(refocusDeps, true);
  }

  /** A scratch result belongs to the scratch file that ran, whatever editor is active now. */
  function handleScratchResult(result: import('./runner/outputParser').ExecutionResult, filePath: string): void {
    statusBar.setResult(result);
    outputChannel.displayResult(result, path.basename(filePath));
    const wsPath = path.dirname(filePath);
    decorationManager.setScratchResult(result, filePath, wsPath);
    paintVisibleEditors(refocusDeps);
    if (result.iterations.length > 0) { iterationStore.load(result.iterations, wsPath); } else { iterationStore.clear(); }
    setContext('alchemist.hasIterationData', iterationStore.getLoops().some(l => iterationStore.isNavigable(l.loopId)));
  }

  /** A loop that was being stepped keeps its iteration view after a repaint. */
  function repaintVisibleEditors(): void {
    paintVisibleEditors(refocusDeps);
    for (const loop of iterationStore.getLoops()) {
      if (!iterationStore.isShowingAll(loop.loopId)) { onIterationChanged(loop.loopId); }
    }
  }

  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection((e) => {
      if (e.textEditor === vscode.window.activeTextEditor) { refocus(refocusDeps); }
    }),
    vscode.window.onDidChangeActiveTextEditor(() => refocus(refocusDeps)),
    // An editor that just became visible has no decorations yet.
    vscode.window.onDidChangeVisibleTextEditors(() => repaintVisibleEditors()),
    // The stepper follows the loops that are loaded: the focused test's, or the scratch run's.
    iterationStore.onDidChange((event) => {
      if (event.kind === 'cleared') { statusBar.hideIterationStepper(); }
      if (event.kind !== 'loaded') { return; }
      const loop = iterationStore.getLoops().find(l => l.iterationCount >= 2);
      if (loop) { statusBar.showIterationStepper(0, loop.iterationCount); } else { statusBar.hideIterationStepper(); }
    }),
  );

  // --- On-save handler ---

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(async (doc) => {
      if (doc.languageId !== 'al') return;

      const filePath = doc.uri.fsPath;
      const scratch = isScratchFile(filePath, scratchManager.getScratchDir());
      // 'current': the runner works out which tests the change affects. 'all': every test, every time.
      const scope = saveScope(scratch);
      if (scope === 'off') return;
      await runPlan(planRun(filePath, scratch, false, scope, workspaceModel), doc, true);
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
    vscode.commands.registerCommand('alchemist.toggleProjectContext', () =>
      scratchManager.toggleProjectContext()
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
      const plan = planRun(filePath, scratch, doc.isDirty, saveScope(scratch), workspaceModel);
      if (plan.kind === 'notInApp') {
        vscode.window.showInformationMessage('This file is not in an AL app.');
        return;
      }
      // Run on save is on: the save handler runs it, so there is one run and not two.
      if (plan.kind === 'saveFirst') { await doc.save(); return; }
      if (doc.isDirty && !(await doc.save())) { return; }
      await runPlan(plan, doc, false);
    }),
    vscode.commands.registerCommand('alchemist.stopRun', () => stopRun({
      gate: testController.gate,
      engine: executionEngine,
      graceMs: STOP_GRACE_MS,
      restart: () => {
        const rp = runnerManager.getPath();
        if (rp) {
          serverProcess = new ServerProcess({ runnerPath: rp });
          executionEngine = new ServerExecutionEngine(serverProcess);
        }
      },
      notify: message => { void vscode.window.showWarningMessage(message); },
      status: statusBar,
    })),
    vscode.commands.registerCommand('alchemist.clearDecorations', () => {
      decorationManager.clearAll();
      iterationStore.clear();
      setContext('alchemist.hasIterationData', false);
      if (!runnerMissingReason) { statusBar.setIdle(); }
    }),
    vscode.commands.registerCommand('alchemist.showOutput', () => {
      outputChannel.show();
    }),
    vscode.commands.registerCommand('alchemist.runWiderScope', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'al') {
        vscode.window.showInformationMessage('ALchemist: open an .al file first');
        return;
      }
      const filePath = editor.document.uri.fsPath;
      const owningApp = workspaceModel.getAppContaining(filePath);
      if (!owningApp) {
        vscode.window.showInformationMessage('ALchemist: file is not inside a known AL app');
        return;
      }
      // Every test of the app and of the apps that depend on it, affected or not.
      await runViaController(workspaceModel.getDependents(owningApp.id).map(a => a.id));
    })
  );

  // --- Iteration navigation ---

  function onIterationChanged(loopId: string): void {
    try {
      // Use the loop's sourceFile to find the relevant editor(s) — NOT
      // vscode.window.activeTextEditor. When the user steps via the
      // Iteration Table panel webview, activeTextEditor is undefined or
      // points at an unrelated text editor, and the stepping flow
      // silently no-op'd (status bar updated, inline values stale).
      // Painting all visible editors that show the loop's file makes the
      // selector right regardless of which UI surface dispatched the step.
      const loop = iterationStore.getLoop(loopId);
      const editors = findEditorsForLoopSourceFile(
        vscode.window.visibleTextEditors,
        loop.sourceFile,
      );
      if (editors.length === 0) {
        // Loop's file isn't open. Still update the status bar so the
        // stepper indicator reflects the current iteration.
        if (iterationStore.isShowingAll(loopId)) {
          statusBar.showIterationStepper(0, loop.iterationCount);
        } else {
          statusBar.showIterationStepper(loop.currentIteration, loop.iterationCount);
        }
        return;
      }

      if (iterationStore.isShowingAll(loopId)) {
        for (const editor of editors) { decorationManager.paint(editor); }
        statusBar.showIterationStepper(0, loop.iterationCount);
        return;
      }

      const step = iterationStore.getStep(loopId, loop.currentIteration);
      const config = vscode.workspace.getConfiguration('alchemist');
      const flashMs = config.get<number>('iterationFlashDuration', 600);
      const changedVars = iterationStore.getChangedValues(loopId, loop.currentIteration);

      for (const editor of editors) {
        decorationManager.applyIterationView(editor, step, changedVars, flashMs, {
          start: loop.loopLine,
          end: loop.loopEndLine,
        });
      }
      statusBar.showIterationStepper(loop.currentIteration, loop.iterationCount);
    } catch (err: any) {
      console.error('ALchemist: iteration change error:', err);
    }
  }

  registerIterationCommands(context, iterationStore);

  // Also apply decorations when store changes from other sources (e.g., table panel clicks)
  context.subscriptions.push(
    iterationStore.onDidChange((event) => {
      if (event.kind === 'iteration-changed' || event.kind === 'show-all') {
        onIterationChanged(event.loopId);
      }
    })
  );

  // Iteration table command
  context.subscriptions.push(
    vscode.commands.registerCommand('alchemist.iterationTable', (loopId?: string) => {
      if (!loopId) {
        const editor = vscode.window.activeTextEditor;
        if (editor) {
          const cursorLine = editor.selection.active.line + 1;
          loopId = findLoopAtCursor(iterationStore.getLoops(), cursorLine) || undefined;
        }
      }
      const id = loopId || iterationStore.getLoops()[0]?.loopId;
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

  // Iteration stepper — CodeLens for project files, decoration for scratch files
  if (vscode.workspace.getConfiguration('alchemist').get<boolean>('showIterationStepper', true)) {
    // CodeLens works in project files (inside workspace folders)
    const codeLensProvider = new IterationCodeLensProvider(iterationStore);
    context.subscriptions.push(
      vscode.languages.registerCodeLensProvider({ language: 'al' }, codeLensProvider),
      codeLensProvider
    );

    // Decoration-based stepper as fallback for scratch files (outside workspace)
    const stepperDecoration = new IterationStepperDecoration(iterationStore);
    context.subscriptions.push(stepperDecoration);
  }

  // --- Hover provider ---

  context.subscriptions.push(
    vscode.languages.registerHoverProvider('al', new CoverageHoverProvider(decorationManager, iterationStore))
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
      awaitEngineReady: () => executionEngineReady,
      runApp: (appId) => runViaController([appId]),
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
