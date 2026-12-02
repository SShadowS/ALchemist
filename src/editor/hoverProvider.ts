import * as vscode from 'vscode';
import { DecorationManager } from './decorations';
import { IterationStore } from '../iteration/iterationStore';
import { pathsEqual } from '../iteration/iterationViewSync';
import { CaptureRecord, LoopInfo } from '../iteration/types';

/** A loop can capture thousands of values; a hover that long is unusable. */
const HOVER_CAPTURE_LIMIT = 50;

export class CoverageHoverProvider implements vscode.HoverProvider {
  constructor(
    private readonly decorationManager: DecorationManager,
    private readonly iterationStore?: IterationStore,
  ) {}

  provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.Hover | undefined {
    try {
      return this.buildHover(document, position);
    } catch (err: any) {
      console.error('ALchemist hover error:', err);
      return undefined;
    }
  }

  private buildHover(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.Hover | undefined {
    const filePath = document.uri.fsPath;
    const lineNumber = position.line + 1; // Convert to 1-indexed

    const stepped = this.steppedLoopAt(filePath, lineNumber);
    if (stepped) { return this.buildIterationHover(filePath, lineNumber, stepped); }

    const wordRange = document.getWordRangeAtPosition(position);
    const hoveredWord = wordRange ? document.getText(wordRange) : '';
    return this.buildAggregateHover(filePath, hoveredWord, lineNumber);
  }

  /** The innermost loop of this file that is being stepped and holds the line. */
  private steppedLoopAt(filePath: string, lineNumber: number): LoopInfo | undefined {
    return this.iterationStore?.getLoops()
      .filter(l => l.currentIteration > 0 && pathsEqual(l.sourceFile, filePath))
      .filter(l => lineNumber >= l.loopLine && lineNumber <= l.loopEndLine)
      .sort((a, b) => (a.loopEndLine - a.loopLine) - (b.loopEndLine - b.loopLine))[0];
  }

  /** The values of the loop's current iteration for the statements on the hovered line, with what they were one iteration before. */
  private buildIterationHover(filePath: string, lineNumber: number, loop: LoopInfo): vscode.Hover | undefined {
    const index = this.decorationManager.getValueSource(filePath)?.model.forFile(filePath);
    if (!index) return undefined;

    const store = this.iterationStore!;
    const values = store.getStep(loop.loopId, loop.currentIteration).captureRecords.filter(r =>
      r.scopeName !== undefined && r.statementId !== undefined && index.lookup(r.scopeName, r.statementId)?.line === lineNumber);
    if (values.length === 0) return undefined;

    const before = loop.currentIteration > 1 ? store.getStep(loop.loopId, loop.currentIteration - 1).captureRecords : [];
    const same = (a: CaptureRecord, b: CaptureRecord) => a.statementId === b.statementId
      && a.scopeName?.toLowerCase() === b.scopeName?.toLowerCase()
      && a.variableName.toLowerCase() === b.variableName.toLowerCase();
    const lines = values.slice(0, HOVER_CAPTURE_LIMIT).map(v => {
      const was = before.find(b => same(b, v))?.value;
      return `${v.variableName} = ${v.value}${was !== undefined && was !== v.value ? `  (was ${was})` : ''}`;
    });

    const markdown = new vscode.MarkdownString();
    markdown.appendMarkdown(`**Iteration ${loop.currentIteration} of ${loop.iterationCount}**\n\n`);
    markdown.appendCodeblock(lines.join('\n'), 'al');
    return new vscode.Hover(markdown);
  }

  /** The values of the focused test (or the scratch run) for the statements on the hovered line of this file. */
  private buildAggregateHover(
    filePath: string,
    hoveredWord: string,
    lineNumber: number,
  ): vscode.Hover | undefined {
    const source = this.decorationManager.getValueSource(filePath);
    const index = source?.model.forFile(filePath);
    if (!source || !index) return undefined;

    const onLine = source.captures.filter(cv =>
      pathsEqual(cv.sourceFile, filePath) && index.lookup(cv.scopeName, cv.statementId)?.line === lineNumber);
    // Narrowed to the hovered word when it names one of them.
    const named = onLine.filter(cv => cv.variableName.toLowerCase() === hoveredWord.toLowerCase());
    const values = named.length > 0 ? named : onLine;
    if (values.length === 0) return undefined;

    const markdown = new vscode.MarkdownString();
    markdown.appendMarkdown(`**ALchemist: ${source.label}**\n\n`);
    markdown.appendCodeblock(
      values.slice(0, HOVER_CAPTURE_LIMIT).map(cv => `${cv.variableName} = ${cv.value}`).join('\n'), 'al');
    if (values.length > 1) {
      const capped = values.length > HOVER_CAPTURE_LIMIT ? `, first ${HOVER_CAPTURE_LIMIT} shown` : '';
      markdown.appendMarkdown(`\n_${values.length} values${capped}_\n`);
    }
    return new vscode.Hover(markdown);
  }
}
