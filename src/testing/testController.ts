import * as vscode from 'vscode';
import * as path from 'path';
import { discoverTestsInWorkspaceSync, DiscoveredTestCodeunit } from './testDiscovery';
import { classifyTest } from '../runner/testOutcome';
import { ExecutionEngine, RunTestsRequest } from '../execution/executionEngine';
import { ExecutionResult, CapturedValue } from '../runner/outputParser';
import { TestEvent } from '../execution/protocolV2Types';
import { WorkspaceModel } from '../workspace/workspaceModel';
import { AlApp } from '../workspace/types';
import { toVsCodeCoverage, getDetails } from '../execution/coverageAdapter';
import { v2ToV1Captured } from '../execution/captureValueAdapter';
import { buildDebugConfiguration } from '../debug/debugLaunch';
import { LatestRun } from './latestRun';

/** `Codeunit<id>.<method>` for a test item (`test-<app guid>-<codeunit id>-<method>`); undefined for any other item. */
/** The ids of the test items among `items` and below them. */
function testIdsUnder(items: readonly vscode.TestItem[]): Set<string> {
  const ids = new Set<string>();
  const walk = (item: vscode.TestItem) => {
    if (item.id.startsWith('test-')) { ids.add(item.id); }
    item.children?.forEach(walk);
  };
  items.forEach(walk);
  return ids;
}

export function exactTestName(item: { id: string } | undefined): string | undefined {
  const m = /^test-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-(\d+)-(.+)$/i.exec(item?.id ?? '');
  return m ? `Codeunit${m[1]}.${m[2]}` : undefined;
}

export interface TestTreeAppNode {
  app: AlApp;
  codeunits: DiscoveredTestCodeunit[];
}

/**
 * Pure helper: for each app in the workspace model, discover its tests and
 * return the App → Codeunit → Procedure tree as plain data. The VS Code
 * TestController wraps this into TestItems.
 */
export function buildTestTree(model: WorkspaceModel): TestTreeAppNode[] {
  return model.getApps().map(app => ({
    app,
    codeunits: discoverTestsInWorkspaceSync(app.path),
  }));
}

/**
 * Groups TestItems by their owning app id, extracted from the compound id
 * format used by refreshTestsFromModel:
 *   app-<guid>
 *   codeunit-<guid>-<codeunitId>
 *   test-<guid>-<codeunitId>-<procName>
 *
 * App GUIDs are 8-4-4-4-12 hex chars (standard UUID format). Items whose ids
 * do not match this pattern are placed in the empty-string bucket.
 */
export function groupTestItemsByApp(items: readonly { id: string }[]): Map<string, { id: string }[]> {
  const groups = new Map<string, { id: string }[]>();
  // Match prefix (app|codeunit|test) followed by a full GUID (8-4-4-4-12 hex).
  const idPattern = /^(?:app|codeunit|test)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
  for (const item of items) {
    const match = idPattern.exec(item.id);
    const appId = match ? match[1] : '';
    const list = groups.get(appId) ?? [];
    list.push(item);
    groups.set(appId, list);
  }
  return groups;
}

/**
 * Decoration sink interface decoupled from the concrete DecorationManager,
 * so the testing layer doesn't pull in editor-decoration module surface area.
 *
 * `setActiveTest` is used by `handleStreamingEvent` (most-recent streaming test
 * becomes active, so its captures win at run end) and by extension.ts cursor-driven
 * selection (Plan E2.1 task 4: cursor position determines which test's captures
 * are displayed).
 */
export interface TestControllerDecorationSink {
  applyResults(editor: vscode.TextEditor, result: ExecutionResult, wsPath: string): unknown;
  setCapturedValuesForTest(testName: string, values: CapturedValue[]): void;
  clearCapturedValueScopes(): void;
  setActiveTest(testName: string | undefined): void;
}

/** Told about every run, whatever started it. */
export interface RunListener {
  onRunStart(): void;
  /** One result per app; `app` is undefined without a workspace model. */
  onResult(result: ExecutionResult, app: AlApp | undefined): void;
  onRunEnd(cancelled: boolean): void;
}

export class AlchemistTestController {
  /** Every run goes through this gate, so two never overlap. */
  readonly gate = new LatestRun();
  private readonly controller: vscode.TestController;
  private readonly testItemsById = new Map<string, vscode.TestItem>();
  private decorationManager?: TestControllerDecorationSink;

  /** The app whose tests are running, so a test line resolves to that app's item. Undefined outside a run. */
  private currentAppId: string | undefined;

  /**
   * Item ids reported (passed/failed/errored) during the current run.
   * Cleared at the start of each `runTests` invocation. Used by the
   * cancel-cleanup path to mark unreported items as `skipped` per
   * spec §471. Tracked inside `handleStreamingEvent` (v2) and
   * `applyV1Result` (v1 fallback).
   */
  private reportedItemIds = new Set<string>();

  /** The item of a v3 test line: codeunit id and method, in the app being run. */
  private resolveTestItem(event: TestEvent): vscode.TestItem | undefined {
    if (event.codeunit === undefined || !event.method) { return undefined; }
    const tail = `-${event.codeunit}-${event.method}`;
    if (this.currentAppId) { return this.testItemsById.get(`test-${this.currentAppId}${tail}`); }
    for (const [id, item] of this.testItemsById) {
      if (id.endsWith(tail)) { return item; }
    }
    return undefined;
  }

  constructor(
    private readonly getEngine: () => ExecutionEngine | undefined | Promise<ExecutionEngine | undefined>,
    private readonly model?: WorkspaceModel,
    private readonly listener: Partial<RunListener> = {},
  ) {
    this.controller = vscode.tests.createTestController('alchemist', 'ALchemist');

    // A Test Explorer run waits its turn and is never replaced by a save.
    const runProfile = this.controller.createRunProfile(
      'Run Tests',
      vscode.TestRunProfileKind.Run,
      (request, token) => this.gate.request(gateToken => this.runTests(request, [token, gateToken]), false),
      true,
    );

    // VS Code 1.88+ supports loadDetailedCoverage on run profiles. We
    // feature-detect via property assignability rather than a typeof
    // check on the prototype because the @types/vscode declaration may
    // not yet expose it.
    if (runProfile && 'loadDetailedCoverage' in runProfile) {
      (runProfile as unknown as {
        loadDetailedCoverage?: (
          testRun: vscode.TestRun,
          fc: vscode.FileCoverage,
          token: vscode.CancellationToken,
        ) => Promise<vscode.StatementCoverage[]>;
      }).loadDetailedCoverage = async (_testRun, fc, _token) => {
        // Empty array signals "no per-statement detail available" — VS Code
        // then degrades to file-level summary, which is the desired fallback
        // for FileCoverage instances created outside this adapter (e.g.
        // synthetic FCs minted by tests, or non-streaming code paths that
        // didn't register details with the adapter cache).
        return getDetails(fc) ?? [];
      };
    }

    // Debug profile: the Debug gutter action starts a DAP session on the same runner.
    this.controller.createRunProfile(
      'Debug Tests',
      vscode.TestRunProfileKind.Debug,
      (request, token) => this.debugTests(request, token),
      false,
    );
  }

  /**
   * Start a debug session for the selected test (or the whole suite when
   * the request carries no specific item).
   */
  private async debugTests(
    request: vscode.TestRunRequest,
    _token: vscode.CancellationToken,
  ): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      vscode.window.showErrorMessage('ALchemist: open a workspace folder before debugging AL tests.');
      return;
    }

    const selected = request.include?.[0];
    const config = buildDebugConfiguration({
      bundleDir: folder.uri.fsPath,
      sourcePaths: this.resolveDebugSourcePaths(selected),
      testName: selected?.label,
      testFilter: exactTestName(selected),
    });
    await vscode.debug.startDebugging(folder, config);
  }

  /**
   * Same multi-app derivation `runTests` uses for ordinary runs (the
   * selected test's app plus its transitive dependency source paths — a
   * declared app dependency does not auto-resolve from a sibling folder).
   * Only meaningful when exactly one item is selected and the model
   * resolves its owning app; otherwise undefined, and
   * `buildDebugConfiguration` falls back to `bundleDir` alone rather than
   * emitting an empty list.
   */
  private resolveDebugSourcePaths(selected: vscode.TestItem | undefined): string[] | undefined {
    if (!this.model) { return undefined; }
    // Nothing selected: every app. v3 takes app folders only, so the workspace folder will not do.
    if (!selected) { return this.model.getApps().map(a => a.path); }
    const [appId] = groupTestItemsByApp([selected]).keys();
    if (!appId) { return undefined; }
    const app = this.model.getApps().find(a => a.id === appId);
    if (!app) { return undefined; }
    const depPaths = this.model.getDependencies(app.id).map(a => a.path);
    return depPaths.length > 0 ? depPaths : [app.path];
  }

  /**
   * Wire the decoration manager so both streaming runs and fallback paths
   * can update inline decorations consistently (Plan E2.1).
   */
  setDecorationManager(dm: TestControllerDecorationSink): void {
    this.decorationManager = dm;
  }

  /**
   * Read-only access to the compound-id TestItem map. Used by the cursor-driven
   * active-test selector (extension.ts). The map updates on
   * `refreshTestsFromModel`; the returned reference reflects the current state
   * but is not stable across refreshes.
   */
  getTestItemsById(): ReadonlyMap<string, vscode.TestItem> {
    return this.testItemsById;
  }

  /** The top-level `app-<guid>` item of an app, or undefined when the tree does not show that app. */
  getAppTestItem(appId: string): vscode.TestItem | undefined {
    // VS Code's TestItemCollection lacks a direct `get(id)` in older API
    // surfaces, but the mock and 1.88+ both expose `forEach`. Walk to find.
    let found: vscode.TestItem | undefined;
    this.controller.items.forEach(item => {
      if (item.id === `app-${appId}`) { found = item; }
    });
    return found;
  }

  /**
   * A run that did not start in the Test Explorer (save, Run Now, Run All), as one TestRun.
   * A newer one replaces it. An empty `include` runs every app.
   */
  runTestsForRequest(request: vscode.TestRunRequest, opts: { affectedOnly?: boolean } = {}): Promise<void> {
    return this.gate.request(gateToken => this.runTests(request, [gateToken], opts), true);
  }

  /** Runs the tests of the given apps. An app the tree does not show yet runs every app: safer than none. */
  async runApps(appIds: string[], opts: { affectedOnly?: boolean } = {}): Promise<void> {
    if (appIds.length === 0) { return; }
    const items = appIds.map(id => this.getAppTestItem(id)).filter((i): i is vscode.TestItem => !!i);
    await this.runTestsForRequest(new vscode.TestRunRequest(items.length > 0 ? items : undefined), opts);
  }

  /**
   * The selection of a request within one app, as the runner takes it: the tests to leave out.
   * `{}` when every test of the app is selected, undefined when none is (the app is not run).
   */
  private selectionFor(app: AlApp, request: vscode.TestRunRequest): Pick<RunTestsRequest, 'excludeTestsExact' | 'runSelectedOnly'> | undefined {
    const all = [...this.testItemsById.values()].filter(i => i.id.startsWith(`test-${app.id}-`));
    const included = request.include?.length ? testIdsUnder(request.include) : undefined;
    const excluded = testIdsUnder(request.exclude ?? []);
    const left = all.filter(i => (included && !included.has(i.id)) || excluded.has(i.id));
    if (left.length === 0) { return {}; }
    if (left.length === all.length) { return undefined; }
    return { excludeTestsExact: left.map(i => exactTestName(i)!), runSelectedOnly: true };
  }

  /** One run. `tokens` are the caller's; the TestRun's own token (the Test Results stop button) is added. */
  private async runTests(
    request: vscode.TestRunRequest,
    tokens: readonly vscode.CancellationToken[],
    opts: { affectedOnly?: boolean } = {},
  ): Promise<void> {
    // Waits for the runner lookup. With no runner the status bar already says so.
    const engine = await this.getEngine();
    if (!engine) { return; }

    this.listener.onRunStart?.();
    const run = this.controller.createTestRun(request);
    const allTokens = [...tokens, run.token];
    const cancelled = () => allTokens.some(t => t.isCancellationRequested);

    // Clear captured value scopes at the start of each run.
    this.decorationManager?.clearCapturedValueScopes();

    // Reset per-run reporting bookkeeping. C1: required so the cancel
    // cleanup path can compute the set of *unreported* items.
    this.reportedItemIds.clear();

    // One handler for every token: the engine is cancelled at most once, and never after the run ended.
    let cancelSent = false;
    const cancelSubs = allTokens.map(t => t.onCancellationRequested(() => {
      if (cancelSent) { return; }
      cancelSent = true;
      engine.cancel().catch(err => {
        console.error('[ALchemist] engine.cancel() failed during user cancellation', err);
      });
    }));

    try {
      if (!this.model) {
        // Legacy single-folder fallback: invoked when the controller is
        // constructed without a WorkspaceModel (older code paths).
        const wsf = vscode.workspace.workspaceFolders?.[0];
        if (!wsf) { return; }
        if (cancelled()) { return; }
        const result = await engine.runTests(
          { sourcePaths: [wsf.uri.fsPath], captureValues: true, iterationTracking: true, coverage: true },
          (event) => this.handleStreamingEvent(run, event),
        );
        this.applyFinalResult(run, result);
        this.listener.onResult?.(result, undefined);
        return;
      }

      // Multi-app mode (T8+): each app is a separate runtests invocation
      // with the dependency closure as the source-paths list. Selection
      // narrows the set of apps; Run All iterates every app.
      //
      // C1: cancellation must short-circuit the loop so we don't keep
      // launching new runtests invocations after the user clicked
      // cancel. The current iteration's await may still be in flight,
      // but no new app is started.
      //
      // currentAppId is set per-iteration so handleStreamingEvent and
      // applyV1Result can scope name lookups to the running app — same
      // bare procedure name across two apps must resolve to the right
      // TestItem.
      const appsToRun = this.resolveAppsForRequest(request);
      for (const app of appsToRun) {
        if (cancelled()) { break; }
        this.currentAppId = app.id;
        const depPaths = this.model.getDependencies(app.id).map(a => a.path);
        const sourcePaths = depPaths.length > 0 ? depPaths : [app.path];
        // The runner picks the tests of an affected run itself and refuses a selection with it.
        const selection = opts.affectedOnly ? { affectedOnly: true } : this.selectionFor(app, request);
        if (!selection) { continue; }
        const result = await engine.runTests(
          { sourcePaths, captureValues: true, iterationTracking: true, coverage: true, ...selection },
          (event) => this.handleStreamingEvent(run, event),
        );
        // Nothing was affected: the coverage of this run is all zero, so the last one stays.
        if (result.summary?.affected?.ran !== 0) { this.applyFinalResult(run, result); }
        this.listener.onResult?.(result, app);
        if (result.cancelled) { break; }
      }
    } finally {
      this.currentAppId = undefined;
      cancelSent = true;
      cancelSubs.forEach(s => s.dispose());
      const wasCancelled = cancelled();
      if (wasCancelled) {
        // C1: per spec §471, items that didn't get a passed/failed/
        // errored event during a cancelled run should be reported as
        // `skipped` so VS Code shows them in a neutral state instead of
        // leaving them stuck in the running spinner.
        const candidateItems: vscode.TestItem[] = request.include && request.include.length > 0
          ? Array.from(request.include)
          : Array.from(this.testItemsById.values());
        for (const item of candidateItems) {
          if (!this.reportedItemIds.has(item.id)) {
            run.skipped(item);
          }
        }
      }
      run.end();
      this.listener.onRunEnd?.(wasCancelled);
    }
  }

  /**
   * Resolves which apps to invoke given a TestRunRequest. With no
   * include selection we run every app in the model; otherwise we group
   * the selected items by app guid and intersect with the model's apps.
   */
  private resolveAppsForRequest(request: vscode.TestRunRequest): AlApp[] {
    if (!this.model) { return []; }
    const apps = this.model.getApps();
    if (!request.include || request.include.length === 0) {
      return apps;
    }
    const groups = groupTestItemsByApp(request.include);
    const result: AlApp[] = [];
    for (const [appId] of groups) {
      const app = apps.find(a => a.id === appId);
      if (app) { result.push(app); }
    }
    return result;
  }

  /**
   * Translates one v2 TestEvent into the appropriate run.passed/failed/
   * errored call. Items unresolvable by the current name+app context
   * are silently dropped — this typically means the discovered tree is
   * stale; the next refresh will re-include them.
   */
  /** Reports one test line on the run. Returns its item, or undefined when the tree has none. */
  private report(run: vscode.TestRun, event: TestEvent): vscode.TestItem | undefined {
    const item = this.resolveTestItem(event);
    if (!item) { return undefined; }
    // Before dispatching, so cancel cleanup does not also mark it skipped.
    this.reportedItemIds.add(item.id);
    const outcome = classifyTest(event);
    switch (outcome.state) {
      case 'passed':
        run.passed(item, event.durationMs);
        if (outcome.flagged) {
          run.appendOutput('Flagged: passed through behaviour AL Runner has not checked against Business Central.\r\n', undefined, item);
        }
        break;
      case 'failed':
        run.failed(item, this.buildTestMessage(event), event.durationMs);
        break;
      case 'notRun':
      case 'skipped':
        // VS Code has no "not run" state; skipped plus the reason is the closest.
        run.skipped(item);
        run.appendOutput(`${outcome.state === 'notRun' ? 'Not run' : 'Skipped'}: ${outcome.reason ?? 'no reason given'}\r\n`, undefined, item);
        break;
      default:
        run.errored(item, this.buildTestMessage(event), event.durationMs);
    }
    return item;
  }

  private handleStreamingEvent(run: vscode.TestRun, event: TestEvent): void {
    if (event.type !== 'test') { return; }
    const item = this.report(run, event);
    if (!item) { return; }

    // The most recent test is the active one until the cursor picks another (extension.ts).
    // The decoration manager is keyed by procedure name, the Test Explorer label.
    this.decorationManager?.setActiveTest(item.label);
  }

  /**
   * Builds a TestMessage from a v2 TestEvent, including:
   * - clickable structured stack frames (VS Code 1.93+, feature-detected)
   * - failure location pinned to the deepest user frame
   * Both are optional; absence is fine.
   */
  private buildTestMessage(event: TestEvent): vscode.TestMessage {
    const message = new vscode.TestMessage(event.message ?? 'Test failed');

    // VS Code 1.93+ supports TestMessageStackFrame for clickable failure
    // frames. We feature-detect via the namespace export; @types/vscode
    // 1.88 doesn't declare it, hence the casts.
    const StackFrameCtor = (vscode as unknown as { TestMessageStackFrame?: new (label: string, uri?: vscode.Uri, position?: vscode.Position) => unknown }).TestMessageStackFrame;
    if (StackFrameCtor && event.stackFrames && event.stackFrames.length > 0) {
      // I4: TODO — VS Code 1.93's TestMessageStackFrame constructor
      // doesn't expose a presentationHint slot. AlStackFrame's hint
      // ('normal' | 'subtle' | 'deemphasize' | 'label') is dropped here.
      // When the VS Code API gains a hint parameter, thread
      // f.presentationHint through to the constructor.
      (message as unknown as { stackTrace?: unknown[] }).stackTrace = event.stackFrames.map(f => typeof f === 'string' ? new StackFrameCtor(f) : new StackFrameCtor(
        f.name ?? '',
        f.source?.path ? vscode.Uri.file(f.source.path) : undefined,
        f.line !== undefined
          ? new vscode.Position(f.line - 1, Math.max(0, (f.column ?? 1) - 1))
          : undefined,
      ));
    }

    if (event.alSourceFile && event.alSourceLine !== undefined) {
      message.location = new vscode.Location(
        vscode.Uri.file(event.alSourceFile),
        new vscode.Position(event.alSourceLine - 1, Math.max(0, (event.alSourceColumn ?? 1) - 1)),
      );
    }

    return message;
  }

  /**
   * Applies the per-app summary's residual data to the run:
   * - emits `addCoverage` per FileCoverage when v2 coverage is present
   * - falls back to v1-shape per-test rendering when streaming events
   *   weren't carried (i.e. v1 server, or future v2 protocol regression)
   */
  private applyFinalResult(run: vscode.TestRun, result: ExecutionResult): void {
    // Each FileCoverage goes straight to VS Code's own coverage view.
    if (result.coverageV2 && typeof (run as unknown as { addCoverage?: (fc: vscode.FileCoverage) => void }).addCoverage === 'function') {
      const fcs = toVsCodeCoverage(result.coverageV2);
      for (const fc of fcs) {
        run.addCoverage(fc);
      }
    }

    // Per-test captures go out here, not per test line: a v3 capture has no file until the
    // summary's coverage table arrives (AL Runner #9986).
    if (this.decorationManager) {
      for (const event of result.testEvents ?? []) {
        const item = this.resolveTestItem(event);
        if (!item || !event.capturedValues?.length) { continue; }
        this.decorationManager.setCapturedValuesForTest(
          item.label, event.capturedValues.map(cv => v2ToV1Captured(cv, event.alSourceFile)));
      }
    }
  }

  /**
   * Multi-app tree refresh. Replaces refreshTests in Task 12.
   *
   * INVARIANT: the `model` passed here must be the same instance stored in
   * `this.model` at construction time. The tree's TestItem ids embed app
   * GUIDs from `model.getApps()`, and `runTests` routes selections back via
   * `this.model.getApps()`. If they diverge, `runTests` silently drops items
   * because `apps.find(a => a.id === appId)` returns undefined.
   */
  async refreshTestsFromModel(model: WorkspaceModel): Promise<void> {
    const tree = buildTestTree(model);
    this.controller.items.replace([]);
    this.testItemsById.clear();
    for (const node of tree) {
      const appItem = this.controller.createTestItem(
        `app-${node.app.id}`,
        node.app.name,
        vscode.Uri.file(node.app.path),
      );
      for (const codeunit of node.codeunits) {
        const codeunitItem = this.controller.createTestItem(
          `codeunit-${node.app.id}-${codeunit.codeunitId}`,
          codeunit.codeunitName,
          vscode.Uri.file(path.join(node.app.path, codeunit.fileName)),
        );
        for (const test of codeunit.tests) {
          const testItem = this.controller.createTestItem(
            `test-${node.app.id}-${codeunit.codeunitId}-${test.name}`,
            test.name,
            vscode.Uri.file(path.join(node.app.path, codeunit.fileName)),
          );
          testItem.range = new vscode.Range(test.line, 0, test.line, 0);
          codeunitItem.children.add(testItem);
          // testItemsById (compound id) is the canonical index. Name
          // resolution at run-time goes through resolveTestItemByName,
          // which scopes lookups to the currently-running app — no
          // cross-app collision.
          this.testItemsById.set(`test-${node.app.id}-${codeunit.codeunitId}-${test.name}`, testItem);
        }
        appItem.children.add(codeunitItem);
      }
      this.controller.items.add(appItem);
    }
  }

  dispose(): void {
    this.controller.dispose();
  }
}
