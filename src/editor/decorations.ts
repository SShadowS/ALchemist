import * as vscode from 'vscode';
import * as path from 'path';
import { ExecutionResult, CoverageEntry, CapturedValue } from '../runner/outputParser';
import { CoverageModel, FileStatementIndex } from '../execution/coverageModel';
import { CaptureRecord, IterationData, IterationStep, MessageRecord } from '../iteration/types';
import { pathsEqual, normalizePath } from '../iteration/iterationViewSync';
import type { RecordTimelineTest } from '../records/recordTimelinePanel';

/** What one test did the last time it ran, keyed by its test item id. */
export interface TestBucket {
  id: string;
  label: string;
  failed: boolean;
  message?: string;
  /** Where the runner said it failed (1-based). Only when it sent a file and a line. */
  failure?: { file: string; line: number; column?: number };
  /** The test file and the 0-based line of its `procedure`. */
  declaration: { file: string; procedureLine: number };
  /** `sourceFile` is absolute. */
  captures: CapturedValue[];
  /** Its Message() calls, with the statement that sent each. */
  messages?: MessageRecord[];
  loops: IterationData[];
  /** Its record events and captures as the runner sent them, for the record timeline. */
  records?: RecordTimelineTest;
  /** The app folder the paths of `loops` are relative to. */
  appPath: string;
  /** The statement index of the app result this came from: ids are unique per runner response only. */
  model: CoverageModel;
  /** Only the statements this test ran, with its own hits. Absent when the runner sent no per-test coverage. */
  hits?: CoverageModel;
}

/** The values to show in one file: of the scratch run in its scratch file, of the focused test elsewhere. */
export interface ValueSource {
  label: string;
  captures: CapturedValue[];
  messages?: MessageRecord[];
  model: CoverageModel;
  /** The hits of this source alone; without it the counts are those of `model`, every test of the run. */
  hits?: CoverageModel;
}

/** A failed test's mark; `line` and `column` are 0-based. `testId`: the test whose run the line is of. No `message`: VS Code shows it there. */
interface FailureMark {
  line: number;
  column: number;
  message?: string;
  testId?: string;
}

/** The stamp of a run's start, and per file it read with unsaved edits the older stamp its lines there are of. */
interface RunStamp { at: number; old: Map<string, number> }

interface ScratchRun {
  result: ExecutionResult;
  filePath: string;
  wsPath: string;
  source: ValueSource;
  run: RunStamp;
}

/** How long a value that changed since the previous iteration stays highlighted. */
const ITERATION_FLASH_MS = 600;

/** A stepped loop: its iteration, the lowercased names to flash, and its 1-based lines. */
interface IterationView {
  step: Pick<IterationStep, 'captureRecords' | 'messageRecords' | 'linesExecuted'>;
  changed: Set<string>;
  range: { start: number; end: number };
}

/** Message texts per 1-based line of one file, placed by the statement that sent them. */
export function messagesByLine(
  messages: Array<{ text: string; scopeName?: string; statementId?: number }>,
  index: FileStatementIndex,
): Map<number, string[]> {
  const lines = new Map<number, string[]>();
  for (const m of messages) {
    if (m.statementId === undefined || !m.scopeName) { continue; }
    const record = index.lookup(m.scopeName, m.statementId);
    if (!record) { continue; }
    const texts = lines.get(record.line);
    if (texts) { texts.push(m.text); } else { lines.set(record.line, [m.text]); }
  }
  return lines;
}

/**
 * Distributes messages across call sites and formats them for display.
 * Returns a map from call index (0-based) to its display string and optional allValues for hover.
 */
export function distributeMessages(callCount: number, messages: string[]): Map<number, { display: string; allValues?: string[] }> {
  const result = new Map<number, { display: string; allValues?: string[] }>();
  if (callCount <= 0 || messages.length === 0) return result;

  const callToMessages = new Map<number, string[]>();

  if (callCount === 1) {
    callToMessages.set(0, messages);
  } else {
    // First call gets first message, last call gets last message
    callToMessages.set(0, [messages[0]]);
    callToMessages.set(callCount - 1, [messages[messages.length - 1]]);

    const middleCalls = callCount - 2;
    const middleMessages = messages.length - 2;

    if (middleCalls > 0 && middleMessages > 0) {
      const batchSize = Math.ceil(middleMessages / middleCalls);
      for (let c = 0; c < middleCalls; c++) {
        const start = 1 + c * batchSize;
        const end = Math.min(start + batchSize, messages.length - 1);
        callToMessages.set(c + 1, messages.slice(start, end));
      }
    }
  }

  for (const [callIdx, msgs] of callToMessages) {
    let display: string;
    let allValues: string[] | undefined;

    if (msgs.length === 1) {
      display = msgs[0];
    } else if (msgs.length <= 3) {
      display = msgs.join(' | ');
    } else {
      // Show first .. last (x count) for loops
      display = `${msgs[0]} \u2025 ${msgs[msgs.length - 1]}  (\u00D7${msgs.length})`;
      allValues = msgs;
    }

    result.set(callIdx, { display, allValues });
  }

  return result;
}

/**
 * The values of one statement and variable, in order, for inline display: the last one, and how many there were.
 * One value is `1`, ten are `56  (last of 10)`, an empty one is `(empty)`. The hover lists them all.
 */
export function formatCaptureGroup(values: string[]): string {
  if (values.length === 0) return '';
  const last = values[values.length - 1] === '' ? '(empty)' : values[values.length - 1];
  return values.length === 1 ? last : `${last}  (last of ${values.length})`;
}

/** One edit of a document, as VS Code reports it: 0-based positions in the text before the event. */
export interface TextChange {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  text: string;
}

/** An edit that moved lines: rows `from`..`to` (0-based) became `added` more rows. `head`: the start of row `from` stayed on it. */
export interface LineShift { from: number; to: number; added: number; head: boolean }

/** The edits of one event that moved lines, lowest in the document first, so each applies to rows the ones before it left alone. */
export function lineShifts(changes: readonly TextChange[], lineText?: (line: number) => string): LineShift[] {
  const shifts: LineShift[] = [];
  // Rows added by the changes above this one: `lineText` reads the text after the event.
  let above = 0;
  for (const { range: { start, end }, text } of [...changes].sort((a, b) => a.range.start.line - b.range.start.line)) {
    const added = text.split('\n').length - 1 - (end.line - start.line);
    if (added !== 0 || end.line !== start.line) {
      // Only white space before the edit: the statement of the row moved with what came after.
      const head = start.character > 0 && (lineText?.(start.line + above) ?? 'x').slice(0, start.character).trim() !== '';
      shifts.unshift({ from: start.line, to: end.line, added, head });
    }
    above += added;
  }
  return shifts;
}

/** Where a 0-based row is after one edit; undefined when the edit deleted it. */
export function shiftLine(row: number, shift: LineShift): number | undefined {
  if (row < shift.from || (row === shift.from && shift.head)) { return row; }
  // ponytail: a row deleted up to its end counts as joined to the row above. The column of the statement would tell.
  if (row >= shift.to) { return row + shift.added; }
  return undefined;
}

export class DecorationManager {
  private readonly coveredDecorationType: vscode.TextEditorDecorationType;
  private readonly uncoveredDecorationType: vscode.TextEditorDecorationType;
  private readonly errorLineDecorationType: vscode.TextEditorDecorationType;
  private readonly capturedValueDecorationType: vscode.TextEditorDecorationType;
  private readonly dimmedDecorationType: vscode.TextEditorDecorationType;
  private readonly messageDecorationType: vscode.TextEditorDecorationType;
  private readonly errorMessageDecorationType: vscode.TextEditorDecorationType;
  private readonly changedValueFlashDecorationType: vscode.TextEditorDecorationType;
  private readonly hitCountDecorationType: vscode.TextEditorDecorationType;
  /** The flash that is still on, per editor. */
  private readonly flashTimers = new Map<vscode.TextEditor, ReturnType<typeof setTimeout>>();

  /** By test item id, oldest result first. Kept between runs; a test's bucket is replaced when it runs again. */
  private readonly buckets = new Map<string, TestBucket>();
  private focusedId: string | undefined;
  private scratch: ScratchRun | undefined;
  /** The files edited since their last run, by normalized path, with the stamp of the last edit. */
  private readonly stale = new Map<string, number>();
  /** The edits of a file that moved lines, in order. Kept while a result from before them is left. */
  private readonly shifts = new Map<string, Array<LineShift & { at: number }>>();
  /** The start of the last completed run that read a file with no unsaved edits. */
  private readonly cleanAt = new Map<string, number>();
  /** The run each bucket came from, by test item id. */
  private readonly ranAt = new Map<string, RunStamp>();
  /** The run that started last: results set from now on are its. */
  private run: RunStamp = { at: 0, old: new Map() };
  /** Orders edits and run starts. */
  private clock = 0;

  constructor(private readonly extensionPath: string) {
    this.coveredDecorationType = vscode.window.createTextEditorDecorationType({
      gutterIconSize: 'contain',
      dark: {
        gutterIconPath: path.join(extensionPath, 'resources', 'gutter-green.svg'),
      },
      light: {
        gutterIconPath: path.join(extensionPath, 'resources', 'light', 'gutter-green.svg'),
      },
    });

    this.uncoveredDecorationType = vscode.window.createTextEditorDecorationType({
      gutterIconSize: 'contain',
      dark: {
        gutterIconPath: path.join(extensionPath, 'resources', 'gutter-gray.svg'),
      },
      light: {
        gutterIconPath: path.join(extensionPath, 'resources', 'light', 'gutter-gray.svg'),
      },
    });

    this.errorLineDecorationType = vscode.window.createTextEditorDecorationType({
      gutterIconSize: 'contain',
      dark: {
        gutterIconPath: path.join(extensionPath, 'resources', 'gutter-red.svg'),
      },
      light: {
        gutterIconPath: path.join(extensionPath, 'resources', 'light', 'gutter-red.svg'),
      },
    });

    // Sets ALchemist's text apart from the code, whatever colours the theme gives the code.
    const inlineBackground = new vscode.ThemeColor('alchemist.inlineBackground');

    this.capturedValueDecorationType = vscode.window.createTextEditorDecorationType({
      after: {
        color: new vscode.ThemeColor('alchemist.capturedValueForeground'),
        margin: '0 0 0 16px',
        fontStyle: 'italic',
        backgroundColor: inlineBackground,
      },
    });

    this.dimmedDecorationType = vscode.window.createTextEditorDecorationType({
      opacity: '0.5',
    });

    this.messageDecorationType = vscode.window.createTextEditorDecorationType({
      after: {
        color: new vscode.ThemeColor('alchemist.messageForeground'),
        margin: '0 0 0 16px',
        fontStyle: 'normal',
        backgroundColor: inlineBackground,
      },
    });

    this.errorMessageDecorationType = vscode.window.createTextEditorDecorationType({
      after: {
        color: new vscode.ThemeColor('alchemist.errorForeground'),
        margin: '0 0 0 16px',
        fontStyle: 'normal',
        backgroundColor: inlineBackground,
      },
    });

    this.changedValueFlashDecorationType = vscode.window.createTextEditorDecorationType({
      after: {
        color: new vscode.ThemeColor('alchemist.capturedValueForeground'),
        margin: '0 0 0 16px',
        fontStyle: 'italic',
        backgroundColor: new vscode.ThemeColor('alchemist.changedValueBackground'),
      },
    });

    this.hitCountDecorationType = vscode.window.createTextEditorDecorationType({
      after: {
        color: new vscode.ThemeColor('alchemist.hitCountForeground'),
        margin: '0 0 0 12px',
        fontStyle: 'italic',
        backgroundColor: inlineBackground,
      },
    });
  }

  /** Replaces the bucket of one test. It becomes the newest. */
  setTestValues(bucket: TestBucket): void {
    this.buckets.delete(bucket.id);
    this.buckets.set(bucket.id, bucket);
    this.ranAt.set(bucket.id, this.run);
  }

  /** The test tree changed: the bucket of a test it no longer has goes, and its failure mark with it. */
  keepTests(has: (id: string) => boolean): void {
    for (const id of [...this.buckets.keys()]) {
      if (!has(id)) { this.buckets.delete(id); this.ranAt.delete(id); }
    }
  }

  /** Keeps the result of a scratch run with the scratch file it belongs to. */
  setScratchResult(result: ExecutionResult, filePath: string, wsPath: string): void {
    const model = CoverageModel.fromFileCoverage(result.coverageV2 ?? [], wsPath);
    this.scratch = {
      result, filePath, wsPath, run: this.run,
      source: {
        label: 'Scratch run',
        captures: result.capturedValues.map(cv => ({ ...cv, sourceFile: cv.sourceFile && path.resolve(wsPath, cv.sourceFile) })),
        messages: result.structuredMessages,
        model, hits: model,
      },
    };
  }

  getBuckets(): TestBucket[] {
    return [...this.buckets.values()];
  }

  /** True when a test or a scratch run left something to show. */
  hasResults(): boolean {
    return this.buckets.size > 0 || this.scratch !== undefined;
  }

  /**
   * A point in time to compare edits with. A run takes one when it starts: the results set until the next one are its.
   * `unsaved`: the files with unsaved edits then, which the runner reads as they are on disk.
   */
  stamp(unsaved: readonly string[] = []): number {
    const at = ++this.clock;
    // ponytail: the disk text counts as that of the file's last clean run, so after a later save the text can sit lines off; a save stamp per file if that matters
    this.run = { at, old: new Map(unsaved.map(normalizePath).map(key => [key, this.cleanAt.get(key) ?? 0])) };
    return at;
  }

  /**
   * A document was edited: its inline text is old. True when it was not stale already.
   * `changes` are the edits of one event, `lineText` a line of the text after it: the lines of the last run follow them.
   */
  markStale(filePath: string, changes: readonly TextChange[] = [], lineText?: (line: number) => string): boolean {
    const key = normalizePath(filePath);
    const first = !this.stale.has(key);
    const at = ++this.clock;
    this.stale.set(key, at);
    const moved = lineShifts(changes, lineText).map(s => ({ ...s, at }));
    if (moved.length > 0) { this.shifts.set(key, [...(this.shifts.get(key) ?? []), ...moved]); }
    return first;
  }

  /** The stamp the lines of a file (normalized) are of: in the run of test `testId`, else in what the file shows. */
  private since(key: string, testId?: string): number {
    const run = testId !== undefined ? this.ranAt.get(testId)
      : this.scratch && normalizePath(this.scratch.filePath) === key ? this.scratch.run
      : this.focusedId !== undefined ? this.ranAt.get(this.focusedId) : undefined;
    return run?.old.get(key) ?? run?.at ?? 0;
  }

  /**
   * Where a 1-based line of a run is now, after the edits since that run. Undefined when it was deleted.
   * The run is that of test `testId`, else that of what the file shows: its scratch run or the focused test.
   */
  lineNow(filePath: string, line: number, testId?: string): number | undefined {
    const key = normalizePath(filePath);
    const since = this.since(key, testId);
    let row: number | undefined = line - 1;
    for (const shift of this.shifts.get(key) ?? []) {
      if (shift.at <= since) { continue; }
      row = shiftLine(row, shift);
      if (row === undefined) { return undefined; }
    }
    return row + 1;
  }

  /** The 0-based row of the document a 1-based line of a run is on now; -1 when it is gone. `testId` as in `lineNow`. */
  private row(editor: vscode.TextEditor, line: number, testId?: string): number {
    const now = this.lineNow(editor.document.uri.fsPath, line, testId);
    return now === undefined || now > editor.document.lineCount ? -1 : now - 1;
  }

  /**
   * A run that started at `startedAt` ended. The files in `folders` (a scratch run: the file itself) with no later edit are fresh again.
   * Not the `unsaved` ones: they had unsaved edits when the run started, and the runner read the file on disk. True when any was stale.
   */
  clearStale(startedAt: number, folders: readonly string[], unsaved: readonly string[] = []): boolean {
    const roots = folders.map(normalizePath);
    const skip = new Set(unsaved.map(normalizePath));
    let cleared = false;
    for (const [file, editedAt] of this.stale) {
      if (skip.has(file)) { continue; }
      const inside = roots.some(root => {
        const rel = path.relative(root, file);
        return !rel.startsWith('..') && !path.isAbsolute(rel);
      });
      if (!inside) { continue; }
      this.cleanAt.set(file, startedAt);
      if (editedAt > startedAt) { continue; }
      this.stale.delete(file);
      cleared = true;
    }
    // An edit from before every result still held moves no line any more. A test that did not run again keeps its own.
    for (const [file, list] of this.shifts) {
      const oldest = Math.min(
        this.cleanAt.get(file) ?? 0,
        this.scratch && normalizePath(this.scratch.filePath) === file ? this.scratch.run.at : Infinity,
        ...[...this.ranAt.values()].map(run => run.old.get(file) ?? run.at),
      );
      const kept = list.filter(s => s.at > oldest);
      if (kept.length > 0) { this.shifts.set(file, kept); } else { this.shifts.delete(file); }
    }
    return cleared;
  }

  /** True when the file was edited since its last run. */
  isStale(filePath: string): boolean {
    return this.stale.has(normalizePath(filePath));
  }

  /** The inline text of one decoration, dimmed while its file is stale. */
  private inline(editor: vscode.TextEditor, contentText: string): vscode.DecorationInstanceRenderOptions {
    const stale = this.isStale(editor.document.uri.fsPath);
    return { after: { contentText, ...(stale && { color: new vscode.ThemeColor('disabledForeground') }) } };
  }

  /** Sets the test whose values are painted. True when it changed. */
  setFocusedTest(id: string | undefined): boolean {
    if (id === this.focusedId) { return false; }
    this.focusedId = id;
    return true;
  }

  getFocusedTest(): string | undefined {
    return this.focusedId;
  }

  /** The values a file shows, or undefined when it shows none. */
  getValueSource(filePath: string): ValueSource | undefined {
    if (this.scratch && pathsEqual(this.scratch.filePath, filePath)) { return this.scratch.source; }
    return this.focusedId === undefined ? undefined : this.buckets.get(this.focusedId);
  }

  /** Paints one editor: the scratch result into its scratch file, the focused test into any other. */
  paint(editor: vscode.TextEditor): void {
    this.render(editor);
  }

  /** Paints one editor with a loop stepped: the All view outside `loopRange` (1-based lines), the iteration inside it. */
  applyIterationView(
    editor: vscode.TextEditor,
    step: IterationView['step'],
    changedVarNames: string[],
    loopRange: { start: number; end: number },
  ): void {
    this.render(editor, { step, changed: new Set(changedVarNames.map(n => n.toLowerCase())), range: loopRange });
  }

  private render(editor: vscode.TextEditor, iter?: IterationView): void {
    this.clearDecorations(editor);

    const config = vscode.workspace.getConfiguration('alchemist');
    const filePath = editor.document.uri.fsPath;
    const scratch = this.scratch && pathsEqual(this.scratch.filePath, filePath) ? this.scratch : undefined;
    const source = this.getValueSource(filePath);
    const inLoop = (line: number) => iter !== undefined && line >= iter.range.start && line <= iter.range.end;

    // A test run shows its coverage through the Test Explorer, so the custom gutter and the dimming are scratch only.
    if (scratch) {
      // In a stepped loop a line counts as run when the iteration ran it.
      const coverage = !iter ? scratch.result.coverage : scratch.result.coverage.map(e => ({
        ...e,
        lines: e.lines.map(l => (inLoop(l.number) ? { ...l, hits: iter.step.linesExecuted.has(l.number) ? 1 : 0 } : l)),
      }));
      if (config.get<boolean>('showScratchCoverage', true)) {
        this.applyCoverageGutters(editor, coverage, filePath, scratch.wsPath);
        this.applyDimming(editor, coverage, filePath, scratch.wsPath);
      }
    }

    // Values, messages and failure marks.
    const inlineValues = config.get<boolean>('showInlineValues', true);
    if (inlineValues) {
      this.applyFailureMarks(editor, scratch ? this.scratchFailures(scratch.result) : this.bucketFailures(filePath));
      if (source) { this.applyInlineMessages(editor, source, iter, inLoop); }
    }

    const valueCounts = source && inlineValues ? this.applyInlineCapturedValues(editor, source, iter, inLoop) : new Map<number, number>();

    if (config.get<boolean>('showHitCounts', true)) {
      // The source's own hits when it has them. Otherwise those of every test of a run, so a file no focused test reached still shows the newest ones.
      const own = source?.hits ? source.hits.forFile(filePath) : source?.model.forFile(filePath);
      const newest = own || source?.hits || scratch ? undefined : this.getBuckets().reverse().find(b => b.model.forFile(filePath));
      // A value text that stands for as many values as the line ran already says the count.
      this.applyHitCounts(editor, own ?? newest?.model.forFile(filePath), (line, hits) => inLoop(line) || valueCounts.get(line) === hits, source?.hits === undefined, newest?.id);
    }
  }

  clearDecorations(editor: vscode.TextEditor): void {
    clearTimeout(this.flashTimers.get(editor));
    this.flashTimers.delete(editor);
    editor.setDecorations(this.coveredDecorationType, []);
    editor.setDecorations(this.uncoveredDecorationType, []);
    editor.setDecorations(this.errorLineDecorationType, []);
    editor.setDecorations(this.capturedValueDecorationType, []);
    editor.setDecorations(this.dimmedDecorationType, []);
    editor.setDecorations(this.messageDecorationType, []);
    editor.setDecorations(this.errorMessageDecorationType, []);
    editor.setDecorations(this.changedValueFlashDecorationType, []);
    editor.setDecorations(this.hitCountDecorationType, []);
  }

  /** Clear Results: every visible editor, every bucket, the scratch result and the focus. */
  clearAll(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.clearDecorations(editor);
    }
    this.buckets.clear();
    this.scratch = undefined;
    this.focusedId = undefined;
    this.stale.clear();
    this.shifts.clear();
    this.cleanAt.clear();
    this.ranAt.clear();
  }

  private applyCoverageGutters(editor: vscode.TextEditor, coverage: CoverageEntry[], filePath: string, workspacePath: string): void {
    const entry = this.findCoverageForFile(coverage, filePath, workspacePath);
    if (!entry) return;

    const covered: vscode.DecorationOptions[] = [];
    const uncovered: vscode.DecorationOptions[] = [];

    for (const line of entry.lines) {
      const lineIndex = this.row(editor, line.number);
      if (lineIndex < 0) continue;
      const range = new vscode.Range(lineIndex, 0, lineIndex, 0);

      if (line.hits > 0) {
        covered.push({
          range,
          hoverMessage: new vscode.MarkdownString(`**Covered** (${line.hits} hit${line.hits > 1 ? 's' : ''})`)
        });
      } else {
        uncovered.push({
          range,
          hoverMessage: new vscode.MarkdownString('**Not covered**')
        });
      }
    }

    editor.setDecorations(this.coveredDecorationType, covered);
    editor.setDecorations(this.uncoveredDecorationType, uncovered);
  }

  private applyDimming(editor: vscode.TextEditor, coverage: CoverageEntry[], filePath: string, workspacePath: string): void {
    const entry = this.findCoverageForFile(coverage, filePath, workspacePath);
    if (!entry) return;

    const dimmed: vscode.DecorationOptions[] = [];
    for (const line of entry.lines) {
      if (line.hits === 0) {
        const lineIndex = this.row(editor, line.number);
        if (lineIndex < 0) continue;
        const range = editor.document.lineAt(lineIndex).range;
        dimmed.push({ range });
      }
    }
    editor.setDecorations(this.dimmedDecorationType, dimmed);
  }

  /** The mark of every failed test that belongs in this file: where the runner said, else on its procedure line. */
  private bucketFailures(filePath: string): FailureMark[] {
    const marks: FailureMark[] = [];
    for (const b of this.buckets.values()) {
      if (!b.failed) { continue; }
      const at = b.failure
        ? { file: b.failure.file, line: b.failure.line - 1, column: (b.failure.column ?? 1) - 1 }
        : { file: b.declaration.file, line: b.declaration.procedureLine, column: 0 };
      // A placed failure has its message from the test run already, on the same line.
      const message = b.failure ? undefined : b.message ?? 'Test failed';
      if (pathsEqual(at.file, filePath)) { marks.push({ line: at.line, column: at.column, message, testId: b.id }); }
    }
    return marks;
  }

  /** A scratch failure is marked on the line the runner gave; one with no line is not marked. */
  private scratchFailures(result: ExecutionResult): FailureMark[] {
    const marks: FailureMark[] = [];
    for (const t of result.tests) {
      if (t.status !== 'failed' || !t.message || t.alSourceLine === undefined) { continue; }
      marks.push({ line: t.alSourceLine - 1, column: (t.alSourceColumn ?? 1) - 1, message: t.message });
    }
    return marks;
  }

  private applyFailureMarks(editor: vscode.TextEditor, marks: FailureMark[]): void {
    const texts: vscode.DecorationOptions[] = [];
    const gutters: vscode.DecorationOptions[] = [];
    for (const m of marks) {
      const line = this.row(editor, m.line + 1, m.testId);
      if (line < 0) { continue; }
      if (m.message !== undefined) {
        texts.push({
          range: new vscode.Range(new vscode.Position(line, m.column), editor.document.lineAt(line).range.end),
          renderOptions: this.inline(editor, `  \u2717 ${m.message}`),
        });
      }
      gutters.push({ range: new vscode.Range(line, 0, line, 0) });
    }
    // One call per type: a second call would replace the ranges of the first.
    editor.setDecorations(this.errorLineDecorationType, gutters);
    editor.setDecorations(this.errorMessageDecorationType, texts);
  }

  /** Each message goes on the line of the statement that sent it; one it cannot place is not shown inline. */
  private applyInlineMessages(
    editor: vscode.TextEditor,
    source: ValueSource,
    iter: IterationView | undefined,
    inLoop: (line: number) => boolean,
  ): void {
    const index = source.model.forFile(editor.document.uri.fsPath);
    // The source's messages outside a stepped loop, the iteration's inside it. With no index nothing is placed.
    const placed = !index ? [] : [
      ...[...messagesByLine(source.messages ?? [], index)].filter(([line]) => !inLoop(line)),
      ...[...messagesByLine(iter?.step.messageRecords ?? [], index)].filter(([line]) => inLoop(line)),
    ];

    const messageDecorations: vscode.DecorationOptions[] = [];
    for (const [line, texts] of placed) {
      const lineIdx = this.row(editor, line);
      if (lineIdx < 0) { continue; }
      const entry = distributeMessages(1, texts).get(0)!;
      let hoverMessage: vscode.MarkdownString | undefined;

      if (entry.allValues) {
        const md = new vscode.MarkdownString();
        md.appendMarkdown(`**ALchemist: ${entry.allValues.length} values**\n\n`);
        md.appendCodeblock(entry.allValues.join('\n'), 'text');
        hoverMessage = md;
      }

      const range = editor.document.lineAt(lineIdx).range;
      messageDecorations.push({
        range,
        hoverMessage,
        renderOptions: this.inline(editor, `  \u2192 ${entry.display}`),
      });
    }

    editor.setDecorations(this.messageDecorationType, messageDecorations);
  }

  /**
   * Places the values of this file by their statement: the source's outside a stepped loop, the iteration's inside it.
   * Returns the 1-based lines that got a value, each with the most values one of its texts stands for.
   */
  private applyInlineCapturedValues(
    editor: vscode.TextEditor,
    source: ValueSource,
    iter: IterationView | undefined,
    inLoop: (line: number) => boolean,
  ): Map<number, number> {
    const filePath = editor.document.uri.fsPath;
    const index = source.model.forFile(filePath);
    if (!index) return new Map();

    const fileValues = source.captures.filter(cv => cv.sourceFile && pathsEqual(cv.sourceFile, filePath));
    const all = this.placeValues(editor, fileValues, index, line => !inLoop(line));
    const stepped = iter ? this.placeValues(editor, iter.step.captureRecords, index, inLoop) : [];
    const flash = stepped.filter(p => iter!.changed.has(p.name)).map(p => p.option);
    const settled = [...all, ...stepped].map(p => p.option);
    const lines = new Map<number, number>();
    for (const p of [...all, ...stepped]) {
      lines.set(p.line, Math.max(lines.get(p.line) ?? 0, p.count));
    }
    if (settled.length === 0) return lines;

    editor.setDecorations(this.capturedValueDecorationType, settled.filter(o => !flash.includes(o)));
    if (flash.length === 0) return lines;
    editor.setDecorations(this.changedValueFlashDecorationType, flash);
    this.flashTimers.set(editor, setTimeout(() => {
      this.flashTimers.delete(editor);
      editor.setDecorations(this.changedValueFlashDecorationType, []);
      editor.setDecorations(this.capturedValueDecorationType, settled);
    }, ITERATION_FLASH_MS));
    return lines;
  }

  /**
   * One inline text per statement and variable, on the line of the statement, for the lines `keep` accepts.
   * A value whose statement the index does not know is not placed. `name` is lowercased.
   */
  private placeValues(
    editor: vscode.TextEditor,
    values: CaptureRecord[],
    index: FileStatementIndex,
    keep: (line: number) => boolean,
  ): Array<{ name: string; line: number; count: number; option: vscode.DecorationOptions }> {
    // AL names are case-insensitive, so the groups are too. The text keeps the case the runner sent.
    const groups = new Map<string, { line: number; row: number; head: CaptureRecord; series: string[] }>();
    for (const cv of values) {
      if (cv.scopeName === undefined || cv.statementId === undefined) continue;
      const key = `${cv.scopeName.toLowerCase()}:${cv.statementId}:${cv.variableName.toLowerCase()}`;
      const group = groups.get(key);
      if (group) { group.series.push(cv.value); continue; }
      const line = index.lookup(cv.scopeName, cv.statementId)?.line;
      const row = line === undefined ? -1 : this.row(editor, line);
      if (line === undefined || row < 0 || !keep(line)) continue;
      groups.set(key, { line, row, head: cv, series: [cv.value] });
    }

    return [...groups.values()].map(({ line, row, head, series }) => ({
      name: head.variableName.toLowerCase(),
      line,
      count: series.length,
      option: {
        range: editor.document.lineAt(row).range,
        renderOptions: this.inline(editor, `  ${head.variableName} = ${formatCaptureGroup(series)}`),
      },
    }));
  }

  /**
   * Paint `ran N×` after every line whose most-executed statement ran more than
   * once, for the lines `skip` (1-based) does not take: a stepped loop's (a count
   * says nothing about one iteration) and those whose value text says the same number.
   *
   * N is the MAX across the line's statements, not the sum: three statements
   * on one line each hit once means the line ran once.
   */
  private applyHitCounts(editor: vscode.TextEditor, index: FileStatementIndex | undefined, skip: (line: number, hits: number) => boolean, allTests: boolean, testId?: string): void {
    const decorations: vscode.DecorationOptions[] = [];
    for (const [line, hits] of index?.lineRollup() ?? []) {
      if (hits <= 1 || skip(line, hits)) continue;
      const lineIndex = this.row(editor, line, testId);
      if (lineIndex < 0) continue;
      decorations.push({
        range: editor.document.lineAt(lineIndex).range,
        renderOptions: this.inline(editor, `  ran ${hits}×${allTests ? ' in all tests' : ''}`),
      });
    }
    editor.setDecorations(this.hitCountDecorationType, decorations);
  }

  private findCoverageForFile(coverage: CoverageEntry[], filePath: string, workspacePath: string): CoverageEntry | undefined {
    // Coverage entry filenames arrive in three shapes depending on producer:
    //   1. relative to workspace, fwd slashes  (legacy v1 cobertura)         e.g. "src/Foo.al"
    //   2. absolute, fwd slashes               (AL.Runner --server / v2)     e.g. "C:/Users/.../Foo.al"
    //   3. absolute, native slashes            (defensive)                   e.g. "C:\Users\...\Foo.al"
    // `filePath` is always native (Windows backslashes from editor.document.uri.fsPath).
    // Normalize both sides to absolute, native, lowercase before comparing.
    const fileAbs = path.normalize(filePath).toLowerCase();
    const relativePath = path.relative(workspacePath, filePath).replace(/\\/g, '/').toLowerCase();
    return coverage.find((e) => {
      const entryNorm = e.filename.replace(/\\/g, '/').toLowerCase();
      // Branch 1: legacy relative-path match
      if (entryNorm === relativePath) return true;
      // Branches 2 & 3: absolute-path match — resolve against ws (resolve()
      // returns absolute as-is when the input already is absolute), normalize
      // to native slashes, and compare case-insensitively (Windows-friendly).
      const entryAbs = path.normalize(path.resolve(workspacePath, e.filename)).toLowerCase();
      return entryAbs === fileAbs;
    });
  }

  dispose(): void {
    this.coveredDecorationType.dispose();
    this.uncoveredDecorationType.dispose();
    this.errorLineDecorationType.dispose();
    this.capturedValueDecorationType.dispose();
    this.dimmedDecorationType.dispose();
    this.messageDecorationType.dispose();
    this.errorMessageDecorationType.dispose();
    this.changedValueFlashDecorationType.dispose();
    this.hitCountDecorationType.dispose();
    for (const timer of this.flashTimers.values()) { clearTimeout(timer); }
    this.flashTimers.clear();
  }
}
