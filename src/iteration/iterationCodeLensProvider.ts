import * as vscode from 'vscode';
import { IterationStore } from './iterationStore';
import { pathsEqual } from './iterationViewSync';

/** Four lenses per loop of this file that can be stepped: previous, the counter, next, Table. */
export function buildCodeLenses(store: IterationStore, documentPath: string): vscode.CodeLens[] {
  const lenses: vscode.CodeLens[] = [];

  for (const loop of store.getLoops()) {
    if (loop.iterationCount < 2 || !store.isNavigable(loop.loopId)) continue;
    if (!pathsEqual(loop.sourceFile, documentPath)) continue;

    const line = loop.loopLine - 1;
    const range = new vscode.Range(line, 0, line, 0);
    const lens = (title: string, command: string, tooltip: string) =>
      new vscode.CodeLens(range, { title, command, tooltip, arguments: [loop.loopId] });

    lenses.push(
      lens('◀', 'alchemist.iterationPrev', 'Previous iteration (Alt+,)'),
      // The counter toggles between the stepped view and All.
      loop.currentIteration === 0
        ? lens(`All (${loop.iterationCount})`, 'alchemist.iterationNext', 'Step through the iterations, starting at 1')
        : lens(`${loop.currentIteration} of ${loop.iterationCount}`, 'alchemist.iterationShowAll', 'Show all iterations'),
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

  constructor(private readonly store: IterationStore) {
    this.storeSubscription = store.onDidChange(() => this.onDidChangeEmitter.fire());
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    return buildCodeLenses(this.store, document.uri.fsPath);
  }

  dispose(): void {
    this.storeSubscription.dispose();
    this.onDidChangeEmitter.dispose();
  }
}
