import * as vscode from 'vscode';
import { IterationStore } from './iterationStore';
import { pathsEqual } from './iterationViewSync';

/** Where a 1-based line of the last run is now, after the edits since; undefined when it was deleted. */
export type LineNow = (filePath: string, line: number) => number | undefined;

/** Four lenses per loop of this file that can be stepped: previous, the counter, next, Table. An inner loop gets them for one run: see `getVisibleLoops`. */
export function buildCodeLenses(store: IterationStore, documentPath: string, lineNow: LineNow = (_file, line) => line): vscode.CodeLens[] {
  const lenses: vscode.CodeLens[] = [];

  for (const loop of store.getVisibleLoops()) {
    if (loop.iterationCount < 2 || !store.isNavigable(loop.loopId)) continue;
    if (!pathsEqual(loop.sourceFile, documentPath)) continue;

    const now = lineNow(documentPath, loop.loopLine);
    if (now === undefined) continue;
    const line = now - 1;
    const range = new vscode.Range(line, 0, line, 0);
    const lens = (title: string, command: string, tooltip: string) =>
      new vscode.CodeLens(range, { title, command, tooltip, arguments: [loop.loopId] });

    // An inner loop ran once per outer iteration: the counter says which run this is.
    const run = loop.parentIteration === null ? '' : `. This run of the loop is of iteration ${loop.parentIteration} of the loop around it.`;

    lenses.push(
      lens('◀', 'alchemist.iterationPrev', 'Previous iteration (Alt+,)'),
      // The counter toggles between the stepped view and All.
      loop.currentIteration === 0
        ? lens(`All (${loop.iterationCount})`, 'alchemist.iterationNext', `Step through the iterations, starting at 1${run}`)
        : lens(`${loop.currentIteration} of ${loop.iterationCount}`, 'alchemist.iterationShowAll', `Show all iterations${run}`),
      lens('▶', 'alchemist.iterationNext', 'Next iteration (Alt+.)'),
      lens('Table', 'alchemist.iterationTable', 'Open the iteration table'),
    );
  }

  return lenses;
}

/** The iteration stepper: the only place the current iteration is shown. */
export class IterationCodeLensProvider implements vscode.CodeLensProvider {
  private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.onDidChangeEmitter.event;
  private readonly storeSubscription: { dispose(): void };

  constructor(private readonly store: IterationStore, private readonly lineNow?: LineNow) {
    this.storeSubscription = store.onDidChange(() => this.onDidChangeEmitter.fire());
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    return buildCodeLenses(this.store, document.uri.fsPath, this.lineNow);
  }

  dispose(): void {
    this.storeSubscription.dispose();
    this.onDidChangeEmitter.dispose();
  }
}
