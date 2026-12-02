// Which test is focused: the one whose values are painted. Pure, no VS Code.
import { pathsEqual } from '../iteration/iterationViewSync';

/** A test declaration: its file and the 0-based line of its `[Test]` attribute. */
export interface DeclaredTest {
  file: string;
  line: number;
}

/** The nearest test declared at or above `line` (0-based) in `file`. */
export function testAtCursor<T extends DeclaredTest>(tests: Iterable<T>, file: string, line: number): T | undefined {
  // ponytail: no parser, so a helper procedure below a test counts as that test. Use tree-sitter-al ranges if that misleads.
  let best: T | undefined;
  for (const t of tests) {
    if (t.line <= line && (!best || t.line > best.line) && pathsEqual(t.file, file)) { best = t; }
  }
  return best;
}

interface FocusBucket {
  id: string;
  failed: boolean;
  captures: readonly { sourceFile: string }[];
}

/** The focus order of the spec: cursor test, current focus, first failing test in the file, first test in the file. */
export function pickFocusedTest(input: {
  cursorTestId: string | undefined;
  currentId: string | undefined;
  buckets: readonly FocusBucket[];
  activeFile: string | undefined;
}): string | undefined {
  const { cursorTestId, currentId, buckets, activeFile } = input;
  if (cursorTestId) { return cursorTestId; }
  if (currentId && buckets.some(b => b.id === currentId)) { return currentId; }
  return focusChoices(buckets, activeFile)[0]?.id;
}

/** The buckets that reached `activeFile` (they have a capture there), failing first: what `Focus Test...` lists. */
export function focusChoices<T extends FocusBucket>(buckets: readonly T[], activeFile: string | undefined): T[] {
  if (!activeFile) { return []; }
  const reached = buckets.filter(b => b.captures.some(c => pathsEqual(c.sourceFile, activeFile)));
  return [...reached.filter(b => b.failed), ...reached.filter(b => !b.failed)];
}
