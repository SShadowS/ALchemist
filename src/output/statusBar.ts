// The one status bar item and the menu behind it.
import * as vscode from 'vscode';
import { ExecutionResult } from '../runner/outputParser';
import { classifyTest, timingsLine } from '../runner/testOutcome';

export type RunMode = 'test' | 'scratch-standalone' | 'scratch-project';

/** The runner's exit code when the code does not compile. */
export const COMPILE_ERROR_EXIT = 3;

/** The runner's exit code when the selection matched no test, or the apps have none. */
export const NO_TEST_EXIT = 6;

/** With no test line for this long, a run is taken to be compiling. */
export const COMPILE_TEXT_AFTER_MS = 3000;

/** What the last run left. Test counts are for the whole run, summed over its apps. */
export type StatusResult =
  /** `leftOut`: how many dependencies the runner left out, so the result is not complete. */
  | { kind: 'tests'; passed: number; total: number; failed: number; leftOut?: number }
  | { kind: 'runFailed'; error: string }
  /** `typing`: a run while typing whose code does not compile yet. */
  | { kind: 'scratch'; ok: boolean; durationMs: number; typing?: boolean };

export interface StatusState {
  /** The locator's reason while there is no usable AL Runner. */
  runnerMissing?: string;
  /** A note about the runner that was found, for the tooltip. */
  runnerNote?: string;
  /** The run that is on: test lines so far, compiling (a compile phase, or 3 s with no test line), Stop pressed. */
  run?: { done: number; compiling: boolean; stopping: boolean; /** The setup phase takes long: a first run downloads in it. */ preparing?: boolean };
  result?: StatusResult;
  /** Where the time of the last test result went, as the runner split it. */
  timings?: string;
  /** The label of the focused test. */
  focus?: string;
}

/** The text of the item. */
export function statusText(state: StatusState): string {
  const { run, result } = state;
  if (state.runnerMissing !== undefined) { return '$(warning) AL Runner missing'; }
  if (run?.stopping) { return '$(sync~spin) Stopping after the current test'; }
  if (run) {
    const what = run.preparing ? 'Preparing, a first run can download 520 MB' : run.compiling ?'Compiling, a first run can take a minute' : run.done > 0 ? `${run.done} done` : 'Running';
    return `$(sync~spin) ${what} $(debug-stop)`;
  }
  if (!result) { return '$(beaker) ALchemist'; }
  if (result.kind === 'runFailed') { return '$(error) Run failed'; }
  if (result.kind === 'scratch') {
    if (result.typing) { return '$(edit) Scratch does not compile yet'; }
    return result.ok ? `$(check) Scratch ${result.durationMs} ms` : '$(warning) Scratch failed';
  }
  const counts = `$(${result.failed > 0 ? 'error' : 'check'}) ${result.passed}/${result.total}`;
  return state.focus ? `${counts} $(eye) ${state.focus}` : counts;
}

export interface MenuItem {
  label: string;
  command: string;
}

/** The actions behind a click on the item. */
export function menuItems(state: { running: boolean; runnerMissing: boolean; hasResults: boolean; hasProfile: boolean; hasSeed: boolean }): MenuItem[] {
  if (state.runnerMissing) {
    return [
      { label: 'Download AL Runner', command: 'alchemist.downloadRunner' },
      { label: 'Open Install Guide', command: 'alchemist.openInstallGuide' },
      { label: 'Find AL Runner Again', command: 'alchemist.findRunner' },
    ];
  }
  return [
    ...(state.running ? [{ label: 'Stop', command: 'alchemist.stopRun' }] : []),
    { label: 'Run Now', command: 'alchemist.runNow' },
    { label: 'Run All Tests', command: 'alchemist.runAll' },
    { label: 'Profile Test at Cursor', command: 'alchemist.profileTest' },
    ...(state.hasProfile ? [{ label: 'Show Record Operations', command: 'alchemist.showRecordOperations' }] : []),
    ...(state.hasSeed ? [{ label: 'Run Again with Same Seed', command: 'alchemist.rerunWithSeed' }] : []),
    ...(state.hasResults ? [
      { label: 'Focus Test...', command: 'alchemist.focusTest' },
      { label: 'Show Record Timeline', command: 'alchemist.showRecordTimeline' },
      { label: 'Clear Results', command: 'alchemist.clearDecorations' },
    ] : []),
    { label: 'Open Scratch File...', command: 'alchemist.openScratchFile' },
    { label: 'Show Log', command: 'alchemist.showLog' },
  ];
}

/** The counts of the run that is on, summed as each app result lands. */
interface RunTotals {
  passed: number;
  total: number;
  failed: number;
  /** The first error line of an app whose run failed. */
  error?: string;
  /** The dependencies the runner left out, each once: several apps of a run can name the same one. */
  leftOut: Set<string>;
}

const noTotals = (): RunTotals => ({ passed: 0, total: 0, failed: 0, leftOut: new Set() });

export class StatusBarManager {
  private readonly item: vscode.StatusBarItem;
  private state: StatusState = {};
  private totals = noTotals();
  private mode: RunMode = 'test';
  private compileTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.item.command = 'alchemist.showMenu';
    this.render();
    this.item.show();
  }

  /** The text of the item. */
  get text(): string { return this.item.text; }

  /** Whether a run is on. */
  get running(): boolean {
    return this.state.run !== undefined;
  }

  /** No usable AL Runner: `reason` is the locator's message. Undefined when one was found. */
  setRunnerMissing(reason: string | undefined): void {
    this.state.runnerMissing = reason;
    this.render();
  }

  /** A note about the runner found, shown as the last line of the tooltip. Undefined removes it. */
  setRunnerNote(note: string | undefined): void {
    this.state.runnerNote = note;
    this.render();
  }

  setRunning(mode: RunMode): void {
    this.mode = mode;
    this.totals = noTotals();
    this.state.run = { done: 0, compiling: false, stopping: false };
    clearTimeout(this.compileTimer);
    this.compileTimer = setTimeout(() => {
      if (this.state.run) { this.state.run.compiling = true; }
      this.render();
    }, COMPILE_TEXT_AFTER_MS);
    this.render();
  }

  /** `done` tests have reported so far. */
  setProgress(done: number): void {
    if (!this.state.run) { return; }
    clearTimeout(this.compileTimer);
    this.state.run.done = done;
    this.state.run.compiling = false;
    this.state.run.preparing = false;
    this.render();
  }

  /** A runner phase started: Compiling shows exactly while it compiles, Preparing once the setup has taken 3 s. */
  setPhase(phase: string): void {
    if (!this.state.run) { return; }
    clearTimeout(this.compileTimer);
    this.state.run.compiling = phase === 'compile';
    this.state.run.preparing = false;
    if (phase === 'setup') {
      this.compileTimer = setTimeout(() => {
        if (this.state.run) { this.state.run.preparing = true; }
        this.render();
      }, COMPILE_TEXT_AFTER_MS);
    }
    this.render();
  }

  /** `Stop Run` was pressed. Nothing to say when no run is on. */
  setStopping(): void {
    if (!this.state.run) { return; }
    this.state.run.stopping = true;
    this.render();
  }

  /** The run is over: the item shows what it left, or what the run before it left. */
  clearRunning(): void {
    clearTimeout(this.compileTimer);
    this.state.run = undefined;
    this.render();
  }

  /** One result: of a scratch run (`typed`: it ran while typing), or of one app of a test run. */
  setResult(result: ExecutionResult, typed = false): void {
    if (result.mode !== 'test') {
      this.state.result = {
        kind: 'scratch', ok: result.exitCode === 0, durationMs: result.durationMs,
        ...(typed && result.exitCode === COMPILE_ERROR_EXIT && { typing: true }),
      };
    } else {
      const t = this.totals;
      // Not summed: with several apps in one run, the last app's line is enough.
      this.state.timings = timingsLine(result.timings);
      const lines = result.testEvents;
      const total = result.summary?.total ?? result.tests.length;
      // No test and a failing exit code: a compile error or a runner error. An app with no test is neither.
      if (result.exitCode !== 0 && result.exitCode !== NO_TEST_EXIT && total === 0) {
        t.error ??= result.stderrOutput[0]?.split(/\r?\n/)[0] || 'The run failed. See the log.';
      }
      t.passed += result.summary?.passed ?? result.tests.filter(x => x.status === 'passed').length;
      t.total += total;
      // Not run, skipped and timed out are not failures.
      t.failed += lines
        ? lines.filter(e => ['failed', 'errored'].includes(classifyTest(e).state)).length
        : result.summary?.failed ?? 0;
      for (const d of result.skippedDependencies ?? []) { t.leftOut.add(d.id ?? `${d.name} ${d.version} ${d.publisher}`); }
      this.state.result = t.error !== undefined
        ? { kind: 'runFailed', error: t.error }
        : { kind: 'tests', passed: t.passed, total: t.total, failed: t.failed, leftOut: t.leftOut.size };
    }
    this.render();
  }

  /** The label of the focused test, or undefined when none is focused. */
  setFocus(label: string | undefined): void {
    this.state.focus = label;
    this.render();
  }

  /** Clear Results: no result and no focused test. */
  clearResult(): void {
    this.state.result = undefined;
    this.state.timings = undefined;
    this.state.focus = undefined;
    this.render();
  }

  private render(): void {
    const { run, result, runnerMissing } = this.state;
    const failed = !run && runnerMissing === undefined
      && (result?.kind === 'runFailed' || (result?.kind === 'tests' && result.failed > 0));
    this.item.text = statusText(this.state);
    this.item.backgroundColor = failed ? new vscode.ThemeColor('statusBarItem.errorBackground') : undefined;
    const note = runnerMissing === undefined && this.state.runnerNote;
    this.item.tooltip = note ? `${this.tooltip()}\n${note}` : this.tooltip();
  }

  private tooltip(): string {
    const { run, result, focus, runnerMissing } = this.state;
    if (runnerMissing !== undefined) { return runnerMissing; }
    if (run?.stopping) { return 'ALchemist: stopping the run'; }
    if (run?.preparing) { return 'ALchemist: AL Runner prepares the run. The first time it can download about 520 MB of Business Central files. Later runs reuse them.'; }
    if (run) { return `ALchemist: running ${this.mode === 'test' ? 'tests' : 'a scratch file'}`; }
    if (!result) { return 'ALchemist: ready'; }
    if (result.kind === 'runFailed') { return result.error; }
    if (result.kind === 'scratch' && result.typing) { return 'ALchemist: the scratch file does not compile yet'; }
    if (result.kind === 'scratch') { return `ALchemist: scratch run, ${result.durationMs} ms`; }
    const counts = `ALchemist: ${result.passed} of ${result.total} passed, ${result.failed} failed`;
    const leftOut = result.leftOut && `${result.leftOut} ${result.leftOut === 1 ? 'dependency' : 'dependencies'} left out, see the log`;
    const lines = [counts, leftOut, this.state.timings, focus && `Inline values: ${focus}`];
    return lines.filter(Boolean).join('\n');
  }

  dispose(): void {
    clearTimeout(this.compileTimer);
    this.item.dispose();
  }
}
