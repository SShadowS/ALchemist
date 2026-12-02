// Fakes shared by the DecorationManager and hover tests.
import * as path from 'path';
import { TestBucket } from '../../src/editor/decorations';
import { CoverageModel } from '../../src/execution/coverageModel';
import { FileCoverage } from '../../src/execution/protocolV2Types';
import { CapturedValue, ExecutionResult } from '../../src/runner/outputParser';

export const WS = path.resolve('/ws');
export const FILE = path.join(WS, 'src', 'Foo.al');
export const TESTS = path.join(WS, 'src', 'Tests.al');

export interface DecorationCall { type: any; ranges: any[] }

/** An editor that records every setDecorations call. */
export function fakeEditor(fsPath: string, calls: DecorationCall[], lineCount = 40): any {
  return {
    document: {
      uri: { fsPath },
      languageId: 'al',
      lineCount,
      lineAt: (i: number) => ({
        text: '',
        range: { start: { line: i, character: 0 }, end: { line: i, character: 10 } },
      }),
    },
    setDecorations: (type: any, ranges: any[]) => { calls.push({ type, ranges }); },
  };
}

/** Every call made for one decoration type, in order. */
export function callsFor(calls: DecorationCall[], type: unknown): DecorationCall[] {
  return calls.filter(c => c.type === type);
}

/** The ranges of the last call for one decoration type. */
export function lastRanges(calls: DecorationCall[], type: unknown): any[] {
  return callsFor(calls, type).pop()?.ranges ?? [];
}

/** The inline texts of the last call for one decoration type. */
export function lastTexts(calls: DecorationCall[], type: unknown): string[] {
  return lastRanges(calls, type).map(r => r.renderOptions.after.contentText as string);
}

/** A capture in FILE unless `sourceFile` says otherwise. */
export function capture(variableName: string, value: string, statementId: number, scopeName = 'S', sourceFile = FILE): CapturedValue {
  return { scopeName, sourceFile, variableName, value, statementId };
}

/** One statement table for FILE, relative to WS. */
export function coverageOf(statements: FileCoverage['statements'], file = 'src/Foo.al'): FileCoverage[] {
  return [{ file, statements }];
}

/** A bucket declared in TESTS, with its model built from `coverage`. */
export function makeBucket(over: Partial<TestBucket> & { id: string }, coverage: FileCoverage[] = []): TestBucket {
  return {
    label: over.id,
    failed: false,
    declaration: { file: TESTS, procedureLine: 5 },
    captures: [],
    loops: [],
    appPath: WS,
    model: CoverageModel.fromFileCoverage(coverage, WS),
    ...over,
  };
}

export function scratchResult(over: Partial<ExecutionResult> = {}): ExecutionResult {
  return {
    mode: 'scratch', tests: [], messages: [], stderrOutput: [], summary: undefined, coverage: [],
    exitCode: 0, durationMs: 1, capturedValues: [], cached: false, iterations: [],
    ...over,
  };
}
