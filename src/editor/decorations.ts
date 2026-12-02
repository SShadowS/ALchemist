import * as vscode from 'vscode';
import * as path from 'path';
import { ExecutionResult, CoverageEntry, CapturedValue } from '../runner/outputParser';
import { CoverageModel, FileStatementIndex } from '../execution/coverageModel';
import { IterationData } from '../iteration/types';
import { pathsEqual } from '../iteration/iterationViewSync';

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
  loops: IterationData[];
  /** The app folder the paths of `loops` are relative to. */
  appPath: string;
  /** The statement index of the app result this came from: ids are unique per runner response only. */
  model: CoverageModel;
}

/** The values to show in one file: of the scratch run in its scratch file, of the focused test elsewhere. */
export interface ValueSource {
  label: string;
  captures: CapturedValue[];
  model: CoverageModel;
}

/** A failed test's mark; `line` and `column` are 0-based. */
interface FailureMark {
  line: number;
  column: number;
  message: string;
}

interface ScratchRun {
  result: ExecutionResult;
  filePath: string;
  wsPath: string;
  source: ValueSource;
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
 * Format an ordered list of captured values for inline display.
 * Mirrors `distributeMessages`'s compact-form convention so messages
 * and captures look consistent in the editor.
 *
 * Examples:
 *   formatCaptureGroup(['1'])                            → '1'
 *   formatCaptureGroup(['1', '2'])                       → '1 | 2'
 *   formatCaptureGroup(['1', '2', '3'])                  → '1 | 2 | 3'
 *   formatCaptureGroup(['2', ..., '56']) // 10 values    → '2 ‥ 56  (×10)'
 */
export function formatCaptureGroup(values: string[]): string {
  if (values.length === 0) return '';
  if (values.length === 1) return values[0];
  if (values.length <= 3) return values.join(' | ');
  return `${values[0]} ‥ ${values[values.length - 1]}  (×${values.length})`;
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
  private flashTimeout: ReturnType<typeof setTimeout> | undefined;

  /** By test item id, oldest result first. Kept between runs; a test's bucket is replaced when it runs again. */
  private readonly buckets = new Map<string, TestBucket>();
  private focusedId: string | undefined;
  private scratch: ScratchRun | undefined;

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

    this.capturedValueDecorationType = vscode.window.createTextEditorDecorationType({
      after: {
        color: new vscode.ThemeColor('alchemist.capturedValueForeground'),
        margin: '0 0 0 16px',
        fontStyle: 'italic',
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
      },
    });

    this.errorMessageDecorationType = vscode.window.createTextEditorDecorationType({
      after: {
        color: new vscode.ThemeColor('alchemist.errorForeground'),
        margin: '0 0 0 16px',
        fontStyle: 'normal',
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
      },
    });
  }

  /** Replaces the bucket of one test. It becomes the newest. */
  setTestValues(bucket: TestBucket): void {
    this.buckets.delete(bucket.id);
    this.buckets.set(bucket.id, bucket);
  }

  /** Keeps the result of a scratch run with the scratch file it belongs to. */
  setScratchResult(result: ExecutionResult, filePath: string, wsPath: string): void {
    this.scratch = {
      result, filePath, wsPath,
      source: {
        label: 'Scratch run',
        captures: result.capturedValues.map(cv => ({ ...cv, sourceFile: cv.sourceFile && path.resolve(wsPath, cv.sourceFile) })),
        model: CoverageModel.fromFileCoverage(result.coverageV2 ?? [], wsPath),
      },
    };
  }

  getBuckets(): TestBucket[] {
    return [...this.buckets.values()];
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
    this.clearDecorations(editor);

    const config = vscode.workspace.getConfiguration('alchemist');
    const filePath = editor.document.uri.fsPath;
    const scratch = this.scratch && pathsEqual(this.scratch.filePath, filePath) ? this.scratch : undefined;
    const source = this.getValueSource(filePath);

    // A test run shows its coverage through the Test Explorer, so the custom gutter and the dimming are scratch only.
    if (scratch) {
      if (config.get<boolean>('showGutterCoverage', true)) {
        this.applyCoverageGutters(editor, scratch.result.coverage, filePath, scratch.wsPath);
      }
      if (config.get<boolean>('dimUncoveredLines', true)) {
        this.applyDimming(editor, scratch.result.coverage, filePath, scratch.wsPath);
      }
    }

    if (config.get<boolean>('showInlineMessages', true)) {
      this.applyFailureMarks(editor, scratch ? this.scratchFailures(scratch.result) : this.bucketFailures(filePath));
      if (scratch) { this.applyInlineMessages(editor, scratch.result, scratch.wsPath); }
    }

    if (config.get<boolean>('showHitCounts', true)) {
      // Counts cover every test of a run, so a file no focused test reached still shows the newest ones.
      const index = source?.model.forFile(filePath)
        ?? (scratch ? undefined : this.getBuckets().reverse().map(b => b.model.forFile(filePath)).find(i => i));
      this.applyHitCounts(editor, index);
    }

    if (source && config.get<boolean>('showCapturedValues', true)) {
      this.applyInlineCapturedValues(editor, source.captures, source.model);
    }
  }

  clearDecorations(editor: vscode.TextEditor): void {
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
  }

  private applyCoverageGutters(editor: vscode.TextEditor, coverage: CoverageEntry[], filePath: string, workspacePath: string): void {
    const entry = this.findCoverageForFile(coverage, filePath, workspacePath);
    if (!entry) return;

    const covered: vscode.DecorationOptions[] = [];
    const uncovered: vscode.DecorationOptions[] = [];

    for (const line of entry.lines) {
      const lineIndex = line.number - 1; // VSCode is 0-indexed
      if (lineIndex < 0 || lineIndex >= editor.document.lineCount) continue;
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
        const lineIndex = line.number - 1;
        if (lineIndex < 0 || lineIndex >= editor.document.lineCount) continue;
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
      if (pathsEqual(at.file, filePath)) { marks.push({ line: at.line, column: at.column, message: b.message ?? 'Test failed' }); }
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
      if (m.line < 0 || m.line >= editor.document.lineCount) { continue; }
      texts.push({
        range: new vscode.Range(new vscode.Position(m.line, m.column), editor.document.lineAt(m.line).range.end),
        renderOptions: { after: { contentText: `  \u2717 ${m.message}` } },
      });
      gutters.push({ range: new vscode.Range(m.line, 0, m.line, 0) });
    }
    // One call per type: a second call would replace the ranges of the first.
    editor.setDecorations(this.errorLineDecorationType, gutters);
    editor.setDecorations(this.errorMessageDecorationType, texts);
  }

  /** Each message goes on the line of the statement that sent it; one it cannot place is not shown inline. */
  private applyInlineMessages(editor: vscode.TextEditor, result: ExecutionResult, workspacePath: string): void {
    const index = result.coverageV2
      ? CoverageModel.fromFileCoverage(result.coverageV2, workspacePath).forFile(editor.document.uri.fsPath)
      : undefined;

    // With no index nothing is placed, and the last run's messages are still cleared below.
    const messageDecorations: vscode.DecorationOptions[] = [];
    for (const [line, texts] of index ? messagesByLine(result.structuredMessages ?? [], index) : []) {
      const lineIdx = line - 1;
      if (lineIdx >= editor.document.lineCount) { continue; }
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
        renderOptions: {
          after: { contentText: `  \u2192 ${entry.display}` },
        },
      });
    }

    editor.setDecorations(this.messageDecorationType, messageDecorations);
  }

  /** Places the captures of this file by their statement, read through the model they came with. */
  private applyInlineCapturedValues(editor: vscode.TextEditor, capturedValues: CapturedValue[], model: CoverageModel): void {
    const filePath = editor.document.uri.fsPath;
    const fileValues = capturedValues.filter(cv => cv.sourceFile && pathsEqual(cv.sourceFile, filePath));
    const index = model.forFile(filePath);
    if (fileValues.length === 0 || !index) return;

    // Group by (statementId, lowercased variable), preserving the ordered
    // series so loops render compactly via formatCaptureGroup. Grouping is
    // case-normalized because AL identifiers are case-insensitive and the
    // runner emits declaration case; display keeps the original case.
    const groupedValues = new Map<string, CapturedValue[]>();
    for (const cv of fileValues) {
      const key = `${cv.scopeName.toLowerCase()}:${cv.statementId}:${cv.variableName.toLowerCase()}`;
      const arr = groupedValues.get(key) ?? [];
      arr.push(cv);
      groupedValues.set(key, arr);
    }

    const decorations: vscode.DecorationOptions[] = [];
    for (const [, group] of groupedValues) {
      const head = group[0];
      const record = index.lookup(head.scopeName, head.statementId);
      if (!record) {
        // Fail visible-but-quiet: a capture the table does not know about is
        // dropped rather than placed by inference. One warning per miss keeps
        // a stale-run mismatch diagnosable without guessing a position.
        console.warn(
          `[ALchemist] no statement record for ${head.scopeName}#${head.statementId} in ${filePath}; capture not placed.`,
        );
        continue;
      }
      const lineIndex = record.line - 1;
      if (lineIndex < 0 || lineIndex >= editor.document.lineCount) continue;

      const display = formatCaptureGroup(group.map(cv => cv.value));
      decorations.push({
        range: editor.document.lineAt(lineIndex).range,
        renderOptions: {
          after: { contentText: `  ${head.variableName} = ${display}` },
        },
      });
    }

    editor.setDecorations(this.capturedValueDecorationType, decorations);
  }

  /**
   * Paint `×N` after every line whose most-executed statement ran more than
   * once. Applied on every run, not only during a Coverage run, so the count
   * is visible in the plain editor.
   *
   * N is the MAX across the line's statements, not the sum: three statements
   * on one line each hit once means the line ran once.
   */
  private applyHitCounts(editor: vscode.TextEditor, index: FileStatementIndex | undefined): void {
    const decorations: vscode.DecorationOptions[] = [];
    for (const [line, hits] of index?.lineRollup() ?? []) {
      if (hits <= 1) continue;
      const lineIndex = line - 1;
      if (lineIndex < 0 || lineIndex >= editor.document.lineCount) continue;
      decorations.push({
        range: editor.document.lineAt(lineIndex).range,
        renderOptions: { after: { contentText: `  ×${hits}` } },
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

  applyIterationView(
    editor: vscode.TextEditor,
    step: { capturedValues: Map<string, string>; messages: string[]; linesExecuted: Set<number> },
    changedVarNames: string[],
    flashDurationMs: number,
    loopLineRange?: { start: number; end: number },
  ): void {
    // Clear existing iteration-specific decorations. hitCountDecorationType
    // is cleared here too: it paints whole-run ×N counts, which would
    // otherwise persist on screen over this single-iteration view (F5).
    editor.setDecorations(this.capturedValueDecorationType, []);
    editor.setDecorations(this.messageDecorationType, []);
    editor.setDecorations(this.changedValueFlashDecorationType, []);
    editor.setDecorations(this.coveredDecorationType, []);
    editor.setDecorations(this.uncoveredDecorationType, []);
    editor.setDecorations(this.dimmedDecorationType, []);
    editor.setDecorations(this.hitCountDecorationType, []);

    if (this.flashTimeout) {
      clearTimeout(this.flashTimeout);
      this.flashTimeout = undefined;
    }

    const config = vscode.workspace.getConfiguration('alchemist');

    // Apply per-iteration coverage gutters (scoped to loop line range)
    if (config.get<boolean>('showGutterCoverage', true)) {
      const covered: vscode.DecorationOptions[] = [];
      const uncovered: vscode.DecorationOptions[] = [];
      const covStart = loopLineRange ? loopLineRange.start - 1 : 0;
      const covEnd = loopLineRange ? loopLineRange.end - 1 : editor.document.lineCount - 1;
      for (let i = covStart; i <= covEnd && i < editor.document.lineCount; i++) {
        const lineNum = i + 1; // 1-based
        const range = new vscode.Range(i, 0, i, 0);
        if (step.linesExecuted.has(lineNum)) {
          covered.push({ range });
        } else {
          uncovered.push({ range });
        }
      }
      editor.setDecorations(this.coveredDecorationType, covered);
      editor.setDecorations(this.uncoveredDecorationType, uncovered);
    }

    // Apply dimming for uncovered lines within loop range
    if (config.get<boolean>('dimUncoveredLines', true)) {
      const dimmed: vscode.DecorationOptions[] = [];
      const dimStart = loopLineRange ? loopLineRange.start - 1 : 0;
      const dimEnd = loopLineRange ? loopLineRange.end - 1 : editor.document.lineCount - 1;
      for (let i = dimStart; i <= dimEnd && i < editor.document.lineCount; i++) {
        const lineNum = i + 1; // 1-based
        if (!step.linesExecuted.has(lineNum)) {
          dimmed.push({ range: editor.document.lineAt(i).range });
        }
      }
      editor.setDecorations(this.dimmedDecorationType, dimmed);
    }

    // Apply per-iteration captured values — only within the active loop's line range
    const valueDecorations: vscode.DecorationOptions[] = [];
    const flashDecorations: vscode.DecorationOptions[] = [];
    const changedSet = new Set(changedVarNames.map((n) => n.toLowerCase()));

    const startLine = loopLineRange ? loopLineRange.start - 1 : 0; // Convert 1-based to 0-based
    const endLine = loopLineRange ? loopLineRange.end - 1 : editor.document.lineCount - 1;

    // Plan E5 Group D (G8 fix): build a case-insensitive lookup against
    // step.capturedValues. AL identifiers are case-insensitive; the
    // runner emits declaration case (e.g., `myint`) while source text
    // may use mixed case (e.g., `myInt`). Lower-key the Map once,
    // preserve original casing for display purposes via `varName`.
    const lowerKeyMap = new Map<string, string>();
    for (const [k, v] of step.capturedValues) {
      lowerKeyMap.set(k.toLowerCase(), v);
    }

    const assignRegex = /\b(\w+)\s*:=/;
    for (let i = startLine; i <= endLine && i < editor.document.lineCount; i++) {
      const lineText = editor.document.lineAt(i).text;
      const match = lineText.match(assignRegex);
      if (match) {
        const varName = match[1];
        const value = lowerKeyMap.get(varName.toLowerCase());
        if (value !== undefined) {
          const range = editor.document.lineAt(i).range;
          const isChanged = changedSet.has(varName.toLowerCase());
          const decorations = isChanged && flashDurationMs > 0 ? flashDecorations : valueDecorations;
          decorations.push({
            range,
            renderOptions: {
              after: { contentText: `  ${varName} = ${value}` },
            },
          });
        }
      }
    }
    editor.setDecorations(this.capturedValueDecorationType, valueDecorations);

    // Apply flash to changed values
    if (flashDecorations.length > 0 && flashDurationMs > 0) {
      editor.setDecorations(this.changedValueFlashDecorationType, flashDecorations);
      this.flashTimeout = setTimeout(() => {
        editor.setDecorations(this.changedValueFlashDecorationType, []);
        editor.setDecorations(this.capturedValueDecorationType, [...valueDecorations, ...flashDecorations]);
        this.flashTimeout = undefined;
      }, flashDurationMs);
    }

    // Apply per-iteration messages
    if (step.messages.length > 0) {
      const messageCallRegex = /\bMessage\s*\(/i;
      const callLines: number[] = [];
      for (let i = 0; i < editor.document.lineCount; i++) {
        if (messageCallRegex.test(editor.document.lineAt(i).text)) {
          callLines.push(i);
        }
      }
      if (callLines.length > 0) {
        const msgDecorations: vscode.DecorationOptions[] = [];
        for (let c = 0; c < callLines.length && c < step.messages.length; c++) {
          const range = editor.document.lineAt(callLines[c]).range;
          msgDecorations.push({
            range,
            renderOptions: {
              after: { contentText: `  \u2192 ${step.messages[c]}` },
            },
          });
        }
        editor.setDecorations(this.messageDecorationType, msgDecorations);
      }
    }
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
    if (this.flashTimeout) {
      clearTimeout(this.flashTimeout);
    }
  }
}
