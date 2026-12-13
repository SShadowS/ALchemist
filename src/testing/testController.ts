import * as vscode from 'vscode';
import * as path from 'path';
import { discoverTestsInWorkspaceSync, DiscoveredTestCodeunit, ListedTest, codeunitsFromList } from './testDiscovery';
import { classifyTest, failureFrame } from '../runner/testOutcome';
import { ExecutionEngine, RunTestsRequest } from '../execution/executionEngine';
import { ExecutionResult } from '../runner/outputParser';
import { TestEvent, TestFrame } from '../execution/protocolV2Types';
import { WorkspaceModel } from '../workspace/workspaceModel';
import { AlApp } from '../workspace/types';
import { toVsCodeCoverage, getDetails, getDetailsForTest, TestItemCoverage } from '../execution/coverageAdapter';
import { CoverageModel } from '../execution/coverageModel';
import { v2ToV1Captured } from '../execution/captureValueAdapter';
import { adaptUpstreamLoop } from '../execution/upstreamExecuteNormalizer';
import { TestBucket } from '../editor/decorations';
import { buildDebugConfiguration } from '../debug/debugLaunch';
import { LatestRun } from './latestRun';

/** The id of a test item, and the key of its value bucket. */
export function testItemId(appId: string, codeunit: number, method: string): string {
  return `test-${appId}-${codeunit}-${method}`;
}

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

/** The profile file of the `n`th app of a run; `tests.alcpuprofile` without a workspace model. */
export function profileFileName(n: number, appName: string | undefined): string {
  return appName === undefined ? 'tests.alcpuprofile' : `${n}-${appName.replace(/[^A-Za-z0-9._-]+/g, '_')}.alcpuprofile`;
}

/** `Codeunit<id>.<method>` for a test item; undefined for any other item. */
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

/** A tree as text, without `line`: the scan has the [Test] line there, the runner only the procedure line. */
function treeKey(tree: TestTreeAppNode[]): string {
  return JSON.stringify(tree, (k, v) => k === 'line' ? undefined : v);
}

/**
 * `scan` plus the tests only the last runner list has: the next list waits behind the save's run,
 * and their result lines need items.
 * ponytail: a listed-only test that was just deleted stays until the next list answers.
 */
function withListedOnly(scan: TestTreeAppNode[], listed: TestTreeAppNode[]): TestTreeAppNode[] {
  return scan.map(node => {
    const codeunits = node.codeunits.map(cu => ({ ...cu, tests: [...cu.tests] }));
    for (const old of listed.find(l => l.app.id === node.app.id)?.codeunits ?? []) {
      const mine = codeunits.find(cu => cu.codeunitId === old.codeunitId && cu.fileName === old.fileName);
      // A codeunit the scan no longer finds is gone: its file was deleted or renamed.
      mine?.tests.push(...old.tests.filter(t => !mine.tests.some(m => m.name === t.name)));
    }
    return { app: node.app, codeunits };
  });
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

/** Takes the value bucket of each test when its app result lands. */
export interface TestControllerDecorationSink {
  setTestValues(bucket: TestBucket): void;
}

/** Told about every run, whatever started it. */
export interface RunListener {
  onRunStart(): void;
  /** A test reported: `done` tests of this run have so far. */
  onProgress(done: number): void;
  /** A runner phase started, on a runner that announces them. */
  onPhase(phase: string): void;
  /** One result per app; `app` is undefined without a workspace model. `profiled`: a profile run, which carries no values or coverage. */
  onResult(result: ExecutionResult, app: AlApp | undefined, profiled?: boolean): void;
  /** The profile files of a profile run that was not cancelled, once, before `onRunEnd`. */
  onProfiles(files: string[]): void;
  onRunEnd(cancelled: boolean): void;
}

export class AlchemistTestController {
  /** Every run goes through this gate, so two never overlap. */
  readonly gate = new LatestRun();
  private readonly controller: vscode.TestController;
  private readonly testItemsById = new Map<string, vscode.TestItem>();
  /** The 0-based `procedure` line of each test item. */
  private readonly procedureLines = new Map<string, number>();
  private decorationManager?: TestControllerDecorationSink;
  /** The Run profile, read by the wiring tests. */
  readonly runProfile: vscode.TestRunProfile;
  /** The Profile Tests profile. */
  readonly profileProfile: vscode.TestRunProfile;
  /** The FileCoverage handed to VS Code by the last run: VS Code cannot read it back. */
  lastCoverage: vscode.FileCoverage[] = [];
  /** The tree shown and the last scan, as `treeKey`s, and a count of refreshes so a late listing is dropped. */
  private shownKey: string | undefined;
  private scanKey: string | undefined;
  private refreshes = 0;
  /** The last tree the runner listed. */
  private listed: TestTreeAppNode[] | undefined;

  /** The item of a v3 test line: codeunit id and method, in the app that ran it. */
  private resolveTestItem(event: TestEvent, appId: string | undefined): vscode.TestItem | undefined {
    if (event.codeunit === undefined || !event.method) { return undefined; }
    if (appId) { return this.testItemsById.get(testItemId(appId, event.codeunit, event.method)); }
    // No workspace model, so no app id: the first item of that codeunit and method.
    const tail = testItemId('', event.codeunit, event.method).slice('test-'.length);
    for (const [id, item] of this.testItemsById) {
      if (id.endsWith(tail)) { return item; }
    }
    return undefined;
  }

  constructor(
    private readonly getEngine: () => ExecutionEngine | undefined | Promise<ExecutionEngine | undefined>,
    private readonly model?: WorkspaceModel,
    private readonly listener: Partial<RunListener> = {},
    /**
     * `tdd`: whether TDD mode is on, read at each run. `listTests`: the runner's list of an app's tests, undefined when it has none.
     * `profileDir`: an emptied folder for the files of a profile run; without it a profile run is an ordinary run.
     */
    private readonly options: { tdd?: () => boolean; listTests?: (appPath: string) => Promise<ListedTest[] | undefined>; profileDir?: () => string } = {},
  ) {
    this.controller = vscode.tests.createTestController('alchemist', 'ALchemist');

    // A Test Explorer run waits its turn and is never replaced by a save.
    const runProfile = this.runProfile = this.controller.createRunProfile(
      'Run Tests',
      vscode.TestRunProfileKind.Run,
      (request, token) => this.gate.request(gateToken => this.runTests(request, [token, gateToken]), false),
      true,
    );

    // Assigned, never feature-detected: VS Code's profile has no such key until it is set.
    // An empty array means no statement detail; the file summary still shows.
    runProfile.loadDetailedCoverage = async (_testRun, fc) => getDetails(fc) ?? [];
    // VS Code 1.96+: the coverage of one test, picked in the coverage view. Older hosts never call it.
    runProfile.loadDetailedCoverageForTest = async (_testRun, fc, item) => getDetailsForTest(fc, item) ?? [];

    // Debug profile: the Debug gutter action starts a DAP session on the same runner.
    this.controller.createRunProfile(
      'Debug Tests',
      vscode.TestRunProfileKind.Debug,
      (request, token) => this.debugTests(request, token),
      false,
    );

    // Not default: VS Code offers it under "Execute Using Profile..." and in the run dropdown.
    this.profileProfile = this.controller.createRunProfile(
      'Profile Tests',
      vscode.TestRunProfileKind.Run,
      (request, token) => this.gate.request(gateToken => this.runTests(request, [token, gateToken], { profile: true }), false),
      false,
    );
  }

  /** Profiles the tests under `items` as the Profile Tests profile does. */
  profileTests(items: readonly vscode.TestItem[]): Promise<void> {
    return this.gate.request(gateToken => this.runTests(new vscode.TestRunRequest([...items]), [gateToken], { profile: true }), false);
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

  /** Where the value buckets of each app result go. */
  setDecorationManager(dm: TestControllerDecorationSink): void {
    this.decorationManager = dm;
  }

  /** The test items by id, as the last `refreshTestsFromModel` left them. The focus order reads their declarations. */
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
   * The selection of a request within one app: the selected tests and the ones left out; the engine sends what the runner takes.
   * `{}` when every test of the app is selected, undefined when none is (the app is not run).
   */
  private selectionFor(app: AlApp, request: vscode.TestRunRequest): Pick<RunTestsRequest, 'testsExact' | 'excludeTestsExact' | 'runSelectedOnly'> | undefined {
    const all = [...this.testItemsById.values()].filter(i => i.id.startsWith(`test-${app.id}-`));
    const included = request.include?.length ? testIdsUnder(request.include) : undefined;
    const excluded = testIdsUnder(request.exclude ?? []);
    const isLeft = (i: vscode.TestItem) => (included && !included.has(i.id)) || excluded.has(i.id);
    const left = all.filter(isLeft);
    if (left.length === 0) { return {}; }
    if (left.length === all.length) { return undefined; }
    return {
      testsExact: all.filter(i => !isLeft(i)).map(i => exactTestName(i)!),
      excludeTestsExact: left.map(i => exactTestName(i)!),
      runSelectedOnly: true,
    };
  }

  /** One run. `tokens` are the caller's; the TestRun's own token (the Test Results stop button) is added. */
  private async runTests(
    request: vscode.TestRunRequest,
    tokens: readonly vscode.CancellationToken[],
    opts: { affectedOnly?: boolean; profile?: boolean } = {},
  ): Promise<void> {
    // Waits for the runner lookup. With no runner the status bar already says so.
    const engine = await this.getEngine();
    if (!engine) { return; }

    // A profile run measures and paints nothing: no values, loops or coverage, so the times are not inflated.
    const profileDir = opts.profile ? this.options.profileDir?.() : undefined;
    const profileFiles: string[] = [];
    const requestFor = (sourcePaths: string[], selection: Partial<RunTestsRequest>, profileName: string): RunTestsRequest => ({
      sourcePaths,
      ...(profileDir === undefined
        ? { captureValues: true, iterationTracking: true, coverage: true, perTestCoverage: true }
        : { captureValues: false }),
      ...selection,
      ...(profileDir !== undefined && { profile: { path: path.join(profileDir, profileName) } }),
      ...(this.options.tdd?.() && { tdd: true }),
    });
    /** Hands one app result on; a profile result only collects its files. */
    const finish = (result: ExecutionResult, app: AlApp | undefined, appPath: string) => {
      if (profileDir !== undefined) {
        profileFiles.push(...(result.profileFiles ?? []));
        this.listener.onResult?.(result, app, true);
        return;
      }
      // Nothing was affected: the coverage of this run is all zero, so the last one and every bucket stay.
      if (result.summary?.affected?.ran !== 0) { this.applyFinalResult(run, result, app?.id, appPath); }
      this.listener.onResult?.(result, app);
    };

    this.listener.onRunStart?.();
    this.lastCoverage = [];
    const run = this.controller.createTestRun(request);
    const allTokens = [...tokens, run.token];
    const cancelled = () => allTokens.some(t => t.isCancellationRequested);

    // The items this run reported, so a cancel marks only the others skipped.
    const reported = new Set<string>();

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
          requestFor([wsf.uri.fsPath], {}, profileFileName(1, undefined)),
          (event) => this.report(run, event, undefined, reported),
          phase => this.listener.onPhase?.(phase),
        );
        finish(result, undefined, wsf.uri.fsPath);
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
      const appsToRun = this.resolveAppsForRequest(request);
      for (const [i, app] of appsToRun.entries()) {
        if (cancelled()) { break; }
        const depPaths = this.model.getDependencies(app.id).map(a => a.path);
        const sourcePaths = depPaths.length > 0 ? depPaths : [app.path];
        // The runner picks the tests of an affected run itself and refuses a selection with it. A profile run is never one.
        const selection = opts.affectedOnly && profileDir === undefined ? { affectedOnly: true } : this.selectionFor(app, request);
        if (!selection) { continue; }
        const result = await engine.runTests(
          requestFor(sourcePaths, selection, profileFileName(i + 1, app.name)),
          // A test line resolves within the app that ran it: two apps may share a codeunit id and method.
          (event) => this.report(run, event, app.id, reported),
          phase => this.listener.onPhase?.(phase),
        );
        // The user stopped the run and its request died with the runner: that is not a failed run.
        if (cancelled() && !result.summary) { break; }
        finish(result, app, app.path);
        if (result.cancelled) { break; }
      }
    } finally {
      cancelSent = true;
      cancelSubs.forEach(s => s.dispose());
      const wasCancelled = cancelled();
      if (profileDir !== undefined && !wasCancelled) { this.listener.onProfiles?.(profileFiles); }
      if (wasCancelled) {
        // C1: per spec §471, items that didn't get a passed/failed/
        // errored event during a cancelled run should be reported as
        // `skipped` so VS Code shows them in a neutral state instead of
        // leaving them stuck in the running spinner.
        const candidateItems: vscode.TestItem[] = request.include && request.include.length > 0
          ? Array.from(request.include)
          : Array.from(this.testItemsById.values());
        for (const item of candidateItems) {
          if (!reported.has(item.id)) {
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

  /** Reports one test line on the run. A line the tree has no item for is dropped: the tree is stale. */
  private report(run: vscode.TestRun, event: TestEvent, appId: string | undefined, reported: Set<string>): void {
    if (event.type !== 'test') { return; }
    const item = this.resolveTestItem(event, appId);
    if (!item) { return; }
    // Before dispatching, so cancel cleanup does not also mark it skipped.
    reported.add(item.id);
    this.listener.onProgress?.(reported.size);
    for (const m of event.messages ?? []) { run.appendOutput(`Message: ${m.text}\r\n`, undefined, item); }
    if (event.stubbed && event.generatedStubs?.length) {
      const many = event.generatedStubs.length > 1;
      run.appendOutput(
        `Ran against ${many ? 'stubs, they do' : 'a stub, it does'} not exist yet:\r\n${event.generatedStubs.map(s => `  ${s}\r\n`).join('')}`,
        undefined, item,
      );
    }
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
  }

  /**
   * A TestMessage for a failed test line. With `frames` (AL Runner #9985) each frame that can be
   * opened is a link and the message sits at the innermost one; without, the text frames are labels.
   */
  private buildTestMessage(event: TestEvent): vscode.TestMessage {
    const message = new vscode.TestMessage(event.message ?? 'Test failed');
    const at = (f: TestFrame) => new vscode.Position(f.line! - 1, Math.max(0, (f.column ?? 1) - 1));

    // VS Code 1.93+; @types/vscode 1.88 does not declare it, hence the casts.
    const StackFrameCtor = (vscode as unknown as { TestMessageStackFrame?: new (label: string, uri?: vscode.Uri, position?: vscode.Position) => unknown }).TestMessageStackFrame;
    if (StackFrameCtor) {
      const frames = event.frames?.map(f => failureFrame([f]) ? new StackFrameCtor(f.name, vscode.Uri.file(f.file!), at(f)) : new StackFrameCtor(f.name))
        ?? event.stackFrames?.map(f => new StackFrameCtor(f));
      if (frames?.length) { (message as unknown as { stackTrace?: unknown[] }).stackTrace = frames; }
    }

    const failure = failureFrame(event.frames);
    if (failure) { message.location = new vscode.Location(vscode.Uri.file(failure.file!), at(failure)); }
    return message;
  }

  /** One app's result: its coverage to the run, and a value bucket per test to the decoration sink. */
  private applyFinalResult(run: vscode.TestRun, result: ExecutionResult, appId: string | undefined, appPath: string): void {
    // Each FileCoverage goes straight to VS Code's own coverage view.
    if (result.coverageV2 && typeof (run as unknown as { addCoverage?: (fc: vscode.FileCoverage) => void }).addCoverage === 'function') {
      // A test's coverage goes by `Codeunit<id>.<method>`, as its test line does.
      const items = new Map((result.testEvents ?? []).map(e => [e.name, this.resolveTestItem(e, appId)]));
      const perTest = (result.perTestCoverage ?? [])
        .map(t => ({ item: items.get(t.test), coverage: t.coverage }))
        .filter((t): t is TestItemCoverage => t.item !== undefined);
      const fcs = toVsCodeCoverage(result.coverageV2, perTest);
      this.lastCoverage.push(...fcs);
      for (const fc of fcs) {
        run.addCoverage(fc);
      }
    }

    // Buckets go out here, not per test line: values and messages are placed through
    // the statement table of the summary.
    // ponytail: a capture carries file and line now (AL Runner #9986), so a bucket could paint as its test ends. Do that if long runs need it.
    if (!this.decorationManager) { return; }
    const model = CoverageModel.fromFileCoverage(result.coverageV2 ?? [], appPath);
    const absolute = (file: string) => path.resolve(appPath, file);
    for (const event of result.testEvents ?? []) {
      const item = this.resolveTestItem(event, appId);
      if (!item?.uri) { continue; }
      const captured = event.capturedValues ?? [];
      const state = classifyTest(event).state;
      const failure = failureFrame(event.frames);
      this.decorationManager.setTestValues({
        id: item.id,
        label: item.label,
        failed: state === 'failed' || state === 'errored',
        message: event.message,
        failure: failure && { file: absolute(failure.file!), line: failure.line!, column: failure.column },
        declaration: {
          file: item.uri.fsPath,
          procedureLine: this.procedureLines.get(item.id) ?? item.range?.start.line ?? 0,
        },
        captures: captured.map(cv => {
          const v1 = v2ToV1Captured(cv);
          return { ...v1, sourceFile: v1.sourceFile && absolute(v1.sourceFile) };
        }),
        messages: event.messages ?? [],
        loops: (event.loops ?? []).map(l => adaptUpstreamLoop(l, captured, event.messages ?? [])),
        appPath,
        model,
      });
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
    const refresh = ++this.refreshes;
    // The scan shows first: a listing waits behind a running request, and a new test needs its item before its result line.
    const scan = buildTestTree(model);
    const scanKey = treeKey(scan);
    if (scanKey !== this.scanKey) {
      this.scanKey = scanKey;
      this.showTree(this.listed ? withListedOnly(scan, this.listed) : scan);
    }
    const listTests = this.options.listTests;
    if (!listTests) { return; }
    const lists = await Promise.all(scan.map(node => listTests(node.app.path)));
    if (refresh !== this.refreshes || lists.some(l => !l)) { return; }
    this.listed = scan.map((node, i) => ({ app: node.app, codeunits: codeunitsFromList(node.app.path, lists[i]!) }));
    this.showTree(this.listed);
  }

  /** Builds the items of `tree`; nothing when it equals the tree shown. */
  private showTree(tree: TestTreeAppNode[]): void {
    const key = treeKey(tree);
    if (key === this.shownKey) { return; }
    this.shownKey = key;
    this.controller.items.replace([]);
    this.testItemsById.clear();
    this.procedureLines.clear();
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
          const id = testItemId(node.app.id, codeunit.codeunitId, test.name);
          const testItem = this.controller.createTestItem(
            id,
            test.name,
            vscode.Uri.file(path.join(node.app.path, codeunit.fileName)),
          );
          testItem.range = new vscode.Range(test.line, 0, test.line, 0);
          codeunitItem.children.add(testItem);
          this.testItemsById.set(id, testItem);
          this.procedureLines.set(id, test.procedureLine);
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
