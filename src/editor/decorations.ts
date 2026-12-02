import * as vscode from 'vscode';
import * as path from 'path';
import { ExecutionResult, CoverageEntry, CapturedValue } from '../runner/outputParser';
import { v2ToV1Captured } from '../execution/captureValueAdapter';
import { CoverageModel, FileStatementIndex } from '../execution/coverageModel';

// Re-export so legacy importers (`import { v2ToV1Captured } from '../editor/decorations'`)
// keep compiling. New code should import from `../execution/captureValueAdapter`
// directly — that's the canonical location and carries the full lossiness JSDoc.
export { v2ToV1Captured };

/** Internal sentinel for the union bucket populated by v1 applyResults. */
const LEGACY_SCOPE_KEY = '__legacy__';

/** Diagnostic stats returned by `applyResults` so callers can log what landed. */
export interface RenderStats {
  /** Total captured values seen in the result (across all tests, all files). */
  captureCount: number;
  /** Captures that matched the active editor's file path. */
  capturesForActiveFile: number;
  /** True when the statement-table model has an entry for the active file. */
  coverageMatched: boolean;
  /** Number of inline-decoration ranges painted (== `setDecorations(..., decorations)` length). */
  inlineDecorationsPainted: number;
  /** Active editor's file path at apply time. */
  filePath: string;
  /** Workspace root used for path resolution. */
  workspacePath: string;
  /** Sample capture sourceFile (first one), surfaced when the filter dropped everything. */
  sampleCaptureSourceFile?: string;
  /** True when the run's coverage carried AL.Runner >= 2.7.0 statement records. */
  statementsAvailable: boolean;
}

interface InlineRenderStats {
  capturesForActiveFile: number;
  coverageMatched: boolean;
  inlineDecorationsPainted: number;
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

  // Track captured variable values per test (v2 streaming wires via setCapturedValuesForTest;
  // v1 / save-on-save fallback stores into the LEGACY_SCOPE_KEY union bucket).
  private capturedValuesByTest = new Map<string, CapturedValue[]>();
  private activeTestName?: string;
  // Statement index for the most recent run. Undefined until a run with a
  // statement table lands; consumed by the hover provider via getCoverageModel().
  private coverageModel: CoverageModel | undefined;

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

  applyResults(editor: vscode.TextEditor, result: ExecutionResult, workspacePath: string): RenderStats {
    const stats: RenderStats = {
      captureCount: 0,
      capturesForActiveFile: 0,
      coverageMatched: false,
      inlineDecorationsPainted: 0,
      filePath: editor.document.uri.fsPath,
      workspacePath,
      statementsAvailable: false,
    };
    this.clearDecorations(editor);

    const config = vscode.workspace.getConfiguration('alchemist');
    const filePath = editor.document.uri.fsPath;

    // A test run shows its coverage through the Test Explorer (TestRun.addCoverage), so the custom
    // gutter would paint it twice. A scratch run has no test run: the custom gutter is all it gets.
    const v2CoverageActive = result.mode === 'test' && !!(result.coverageV2 && result.coverageV2.length > 0);

    // Apply gutter coverage (legacy/v1 path only)
    if (config.get<boolean>('showGutterCoverage', true) && !v2CoverageActive) {
      this.applyCoverageGutters(editor, result.coverage, filePath, workspacePath);
    } else if (v2CoverageActive) {
      // Clear any leftover custom gutter decorations from a prior v1 run so
      // the editor doesn't render both custom SVGs and VS Code-native gutter.
      editor.setDecorations(this.coveredDecorationType, []);
      editor.setDecorations(this.uncoveredDecorationType, []);
    }

    // Apply dimming for uncovered lines (still keyed off legacy CoverageEntry)
    if (config.get<boolean>('dimUncoveredLines', true) && !v2CoverageActive) {
      this.applyDimming(editor, result.coverage, filePath, workspacePath);
    }

    // Apply inline error messages from test failures. Inline error decoration
    // continues to land at result.tests[i].alSourceLine, which T6 populated
    // from the deepest user-frame in the v2 stack — so v2 gets correct
    // positions without changes here.
    if (config.get<boolean>('showInlineMessages', true)) {
      this.applyInlineErrors(editor, result);
      this.applyInlineMessages(editor, result, workspacePath);
    }

    // Captured variable values:
    // - v1 (no protocolVersion / undefined): top-level result.capturedValues holds the union.
    // - v2 (protocolVersion === 2): per-test arrays live on result.tests[i].capturedValues
    //   and use the v2 shape (objectName instead of sourceFile, value: unknown).
    //   We flatten + translate to v1 shape so applyInlineCapturedValues and the
    //   hover union path stay backward-compatible.
    //
    // Per-test scoping (Plan E2.1): Cursor-driven selection via `setActiveTest` +
    // streaming wiring via `setCapturedValuesForTest` now drive the Test-Explorer path
    // and save-triggered path equally. The LEGACY_SCOPE_KEY union bucket remains as
    // the safety-net fallback when neither active test nor streaming context resolves.
    let captured: CapturedValue[];
    if (result.protocolVersion === 2) {
      captured = result.tests.flatMap(t =>
        (t.capturedValues ?? []).map(cv => v2ToV1Captured(cv, t.alSourceFile))
      );
    } else {
      captured = result.capturedValues;
    }

    // AL.Runner >= 2.7.0 sends a per-statement table; it is the only source of
    // capture positions. Older runners are refused at install time
    // (MIN_AL_RUNNER_VERSION) and render no captures rather than guessed ones.
    this.coverageModel = result.coverageV2
      ? CoverageModel.fromFileCoverage(result.coverageV2, workspacePath)
      : undefined;
    stats.statementsAvailable = this.coverageModel?.hasStatements ?? false;

    if (config.get<boolean>('showHitCounts', true) && this.coverageModel !== undefined) {
      this.applyHitCounts(editor, this.coverageModel, filePath);
    }

    this.capturedValuesByTest.set(LEGACY_SCOPE_KEY, captured);
    stats.captureCount = captured.length;
    if (config.get<boolean>('showCapturedValues', true) && captured.length > 0 && this.coverageModel !== undefined) {
      const inlineStats = this.applyInlineCapturedValues(editor, captured, this.coverageModel, workspacePath);
      stats.capturesForActiveFile = inlineStats.capturesForActiveFile;
      stats.coverageMatched = inlineStats.coverageMatched;
      stats.inlineDecorationsPainted = inlineStats.inlineDecorationsPainted;
      if (inlineStats.capturesForActiveFile === 0) {
        stats.sampleCaptureSourceFile = captured[0].sourceFile;
      }
    }
    return stats;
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

  clearAll(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.clearDecorations(editor);
    }
    this.coverageModel = undefined;
  }

  /**
   * Returns captured values for hover/inline display.
   *
   * - When an active test is set (cursor-driven via setActiveTest from
   *   extension.ts, or most-recent streaming test from handleStreamingEvent),
   *   returns ONLY that test's captures.
   * - When no active test, returns the union across all tests (preserves
   *   pre-v2 "show all captures" behaviour).
   * - Both applyResults and streaming clients populate this map:
   *   applyResults via LEGACY_SCOPE_KEY union bucket; v2 streaming via
   *   setCapturedValuesForTest(testName, ...) per-test wiring.
   */
  getCapturedValues(): CapturedValue[] {
    if (this.activeTestName !== undefined) {
      return this.capturedValuesByTest.get(this.activeTestName) ?? [];
    }
    const all: CapturedValue[] = [];
    for (const arr of this.capturedValuesByTest.values()) {
      for (const cv of arr) { all.push(cv); }
    }
    return all;
  }

  /**
   * Statement index for the most recent run, or undefined when none landed.
   * The hover provider reads positions and hit counts from here.
   */
  getCoverageModel(): CoverageModel | undefined {
    return this.coverageModel;
  }

  /**
   * Record per-test captured values from a v2 streaming TestEvent.
   * Called by TestController.handleStreamingEvent (v2 streaming path).
   */
  setCapturedValuesForTest(testName: string, values: CapturedValue[]): void {
    this.capturedValuesByTest.set(testName, values);
  }

  /**
   * Set which test's captured values to display in editor decorations.
   * Pass `undefined` to fall back to the union (show-all) view.
   * Caller is responsible for re-triggering applyResults / applyInlineCapturedValues
   * to refresh visible decorations.
   */
  setActiveTest(testName: string | undefined): void {
    this.activeTestName = testName;
  }

  /** Clear all per-test scope (e.g. when starting a new test run). */
  clearCapturedValueScopes(): void {
    this.capturedValuesByTest.clear();
    this.activeTestName = undefined;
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

  private applyInlineErrors(editor: vscode.TextEditor, result: ExecutionResult): void {
    // Parse AL line references from stderr and test failure messages
    const errorDecorations: vscode.DecorationOptions[] = [];
    const alLineRegex = /\[AL line ~?(\d+) in (\w+)\]/;

    for (const test of result.tests) {
      if (test.status === 'failed' && test.message) {
        let lineNumber: number | undefined;

        // Prefer alSourceLine from JSON output (exact mapping)
        if (test.alSourceLine !== undefined) {
          lineNumber = test.alSourceLine - 1; // Convert to 0-based
        } else {
          // Fallback: parse from stack trace
          const fullText = [test.message, test.stackTrace || ''].join('\n');
          const match = fullText.match(alLineRegex);
          if (match) {
            lineNumber = parseInt(match[1], 10) - 1;
          }
        }

        if (lineNumber !== undefined && lineNumber >= 0 && lineNumber < editor.document.lineCount) {
          // Use column for precise positioning if available
          const col = test.alSourceColumn !== undefined ? test.alSourceColumn - 1 : 0;
          const startPos = new vscode.Position(lineNumber, col);
          const range = new vscode.Range(startPos, editor.document.lineAt(lineNumber).range.end);
          errorDecorations.push({
            range,
            renderOptions: {
              after: { contentText: `  \u2717 ${test.message}` },
            },
          });

          // Also set red gutter for this line
          editor.setDecorations(this.errorLineDecorationType, [{ range: new vscode.Range(lineNumber, 0, lineNumber, 0) }]);
        }
      }
    }

    editor.setDecorations(this.errorMessageDecorationType, errorDecorations);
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

  private applyInlineCapturedValues(
    editor: vscode.TextEditor,
    capturedValues: CapturedValue[],
    model: CoverageModel,
    workspacePath: string,
  ): InlineRenderStats {
    const stats: InlineRenderStats = { capturesForActiveFile: 0, coverageMatched: false, inlineDecorationsPainted: 0 };
    if (capturedValues.length === 0) return stats;

    const filePath = editor.document.uri.fsPath;
    const filePathNorm = path.normalize(filePath).toLowerCase();
    const fileValues = capturedValues.filter(cv => {
      if (!cv.sourceFile) return false;
      const resolved = path.resolve(workspacePath, cv.sourceFile);
      return path.normalize(resolved).toLowerCase() === filePathNorm;
    });
    stats.capturesForActiveFile = fileValues.length;
    if (fileValues.length === 0) return stats;

    const index = model.forFile(filePath);
    if (!index) return stats;
    stats.coverageMatched = true;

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
    stats.inlineDecorationsPainted = decorations.length;
    return stats;
  }

  /**
   * Paint `×N` after every line whose most-executed statement ran more than
   * once. Applied on every run, not only during a Coverage run, so the count
   * is visible in the plain editor.
   *
   * N is the MAX across the line's statements, not the sum: three statements
   * on one line each hit once means the line ran once.
   */
  private applyHitCounts(editor: vscode.TextEditor, model: CoverageModel, filePath: string): void {
    const index = model.forFile(filePath);
    if (!index) { editor.setDecorations(this.hitCountDecorationType, []); return; }

    const decorations: vscode.DecorationOptions[] = [];
    for (const [line, hits] of index.lineRollup()) {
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
    this.coverageModel = undefined;
  }
}
