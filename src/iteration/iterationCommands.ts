import * as vscode from 'vscode';
import { IterationStore } from './iterationStore';
import { pathsEqual } from './iterationViewSync';
import { LoopInfo } from './types';

/**
 * Find the innermost loop containing the cursor, or the nearest loop above.
 * cursorLine is 1-based (matches LoopInfo.loopLine).
 */
export function findLoopAtCursor(loops: LoopInfo[], cursorLine: number): string | null {
  // Find all loops containing the cursor, pick the innermost (smallest range)
  const containing = loops
    .filter((l) => cursorLine >= l.loopLine && cursorLine <= l.loopEndLine)
    .sort((a, b) => (a.loopEndLine - a.loopLine) - (b.loopEndLine - b.loopLine));

  if (containing.length > 0) return containing[0].loopId;

  // No containing loop — find nearest loop above cursor (highest loopEndLine that is still below cursor)
  const above = loops
    .filter((l) => l.loopEndLine < cursorLine)
    .sort((a, b) => b.loopEndLine - a.loopEndLine);

  return above.length > 0 ? above[0].loopId : null;
}

/** The loop a command acts on: the one a lens named, else the loop of the editor's file at its cursor. Only a loop that can be stepped. */
export function targetLoopId(
  store: IterationStore,
  editor: Pick<vscode.TextEditor, 'document' | 'selection'> | undefined,
  explicitLoopId?: string,
): string | null {
  if (explicitLoopId) return store.isNavigable(explicitLoopId) ? explicitLoopId : null;
  if (!editor) return null;
  const file = editor.document.uri.fsPath;
  const loops = store.getVisibleLoops().filter((l) => store.isNavigable(l.loopId) && pathsEqual(l.sourceFile, file));
  return findLoopAtCursor(loops, editor.selection.active.line + 1);
}

export function registerIterationCommands(
  context: vscode.ExtensionContext,
  store: IterationStore,
): void {
  const onLoop = (command: string, act: (loopId: string) => void) =>
    vscode.commands.registerCommand(command, (loopId?: string) => {
      const id = targetLoopId(store, vscode.window.activeTextEditor, loopId);
      if (id) { act(id); }
    });
  context.subscriptions.push(
    onLoop('alchemist.iterationNext', (id) => store.nextIteration(id)),
    onLoop('alchemist.iterationPrev', (id) => store.prevIteration(id)),
    onLoop('alchemist.iterationShowAll', (id) => store.showAll(id)),
  );
}
