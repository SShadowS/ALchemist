import * as path from 'path';
import * as vscode from 'vscode';

/** One compile error of a run. Line and column count from 1. */
export interface CompileError {
  file: string;
  line: number;
  column: number;
  message: string;
  code?: string;
}

// `<file>(<line>,<column>): error[ <code>]: <message>`
const ERROR_TEXT = /^.*?\((\d+),(\d+)\): error(?: (\w+))?: (.*)$/s;

/**
 * The runner's `compilationErrors` as positions.
 * The file is absolute on a runner with absoluteCompilationErrorFiles, else relative to the folder it runs in (the extension host's).
 */
export function parseCompileErrors(
  entries: Array<{ file: string; errors: string[] }> | undefined,
  cwd = process.cwd(),
): CompileError[] {
  const result: CompileError[] = [];
  for (const entry of entries ?? []) {
    if (typeof entry?.file !== 'string' || !Array.isArray(entry.errors)) { continue; }
    const file = path.resolve(cwd, entry.file);
    for (const text of entry.errors) {
      const m = ERROR_TEXT.exec(text);
      result.push(m
        ? { file, line: Number(m[1]), column: Number(m[2]), ...(m[3] && { code: m[3] }), message: m[4] }
        : { file, line: 1, column: 1, message: text });
    }
  }
  return result;
}

/** The part of a DiagnosticCollection the errors go to. */
export interface ProblemSink {
  set(uri: vscode.Uri, diagnostics: vscode.Diagnostic[]): void;
  delete(uri: vscode.Uri): void;
}

/** Adds the errors to the Problems view, per file. The caller clears the collection when a run starts. */
export function showCompileErrors(collection: Pick<ProblemSink, 'set'>, errors: CompileError[]): void {
  const byFile = new Map<string, vscode.Diagnostic[]>();
  for (const e of errors) {
    // An empty range: VS Code underlines the word at it.
    const at = new vscode.Position(e.line - 1, e.column - 1);
    const diagnostic = new vscode.Diagnostic(new vscode.Range(at, at), e.message, vscode.DiagnosticSeverity.Error);
    diagnostic.source = 'AL Runner';
    if (e.code) { diagnostic.code = e.code; }
    byFile.set(e.file, [...(byFile.get(e.file) ?? []), diagnostic]);
  }
  for (const [file, diagnostics] of byFile) { collection.set(vscode.Uri.file(file), diagnostics); }
}

/** A scratch run replaces the scratch file's errors with its own. */
export function showScratchCompileErrors(collection: ProblemSink, scratchFile: string, result: { compileErrors?: CompileError[] }): void {
  // ponytail: errors a scratch run reported in app files stay until the next test run empties the list.
  collection.delete(vscode.Uri.file(scratchFile));
  if (result.compileErrors) { showCompileErrors(collection, result.compileErrors); }
}
