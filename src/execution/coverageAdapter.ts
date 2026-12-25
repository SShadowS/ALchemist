import * as vscode from 'vscode';
import { FileCoverage, StatementRecord } from './protocolV2Types';

/**
 * Per-FileCoverage statement-detail registry.
 *
 * VS Code's public `FileCoverage` class does not expose a place to attach
 * detailed per-statement data; the framework instead requests it lazily via
 * `TestRunProfile.loadDetailedCoverage(testRun, fileCoverage, token)`. We
 * therefore stash the details out-of-band, keyed by the FileCoverage
 * instance, and expose `getDetails(fc)` so the consumer (TestController)
 * can retrieve them inside that callback without re-deriving them.
 *
 * A WeakMap is used so the entry is collected together with its
 * FileCoverage; nothing in the adapter holds either alive past its useful
 * lifetime. This replaces the previous approach of attaching a
 * `detailedCoverage` runtime property via an unsafe cast.
 */
const detailsByFc = new WeakMap<vscode.FileCoverage, vscode.StatementCoverage[]>();
/** Per FileCoverage, the statements each test ran, by test item id. */
const detailsByTest = new WeakMap<vscode.FileCoverage, Map<string, vscode.StatementCoverage[]>>();

/** The coverage of one test, with the Test Explorer item it belongs to. */
export interface TestItemCoverage {
  item: vscode.TestItem;
  coverage: FileCoverage[];
}

/**
 * Translate AL.Runner protocol-v2 `FileCoverage[]` into VS Code's native
 * `FileCoverage[]` shape so callers can pass the result directly to
 * `vscode.TestRun.addCoverage()`.
 *
 * AL.Runner emits 1-indexed line/column numbers; VS Code's `Position`
 * (and the `Range` each detail's `location` is composed from) is
 * 0-indexed. This adapter performs the offset.
 *
 * Hit-count semantics: details are built from AL.Runner >= 2.7.0's
 * per-statement coverage table (`FileCoverage.statements`), where each
 * statement carries its own count — unlike the older `lines[]` rollup,
 * which sums hits across every statement sharing a line. VS Code's
 * `StatementCoverage.executed` accepts an integer hit count; we pass it
 * through directly (no max-1 clamping). `0` means uncovered, any positive
 * value means covered.
 *
 * Implementation notes:
 *
 * - We use the explicit `FileCoverage(uri, statementCoverage)` constructor
 *   rather than the `FileCoverage.fromDetails(uri, details)` static
 *   factory. The factory derives totals from the detail array, but the
 *   runner reports `totalStatements`/`hitStatements` independently of the
 *   entries it surfaces (real fixtures show more total statements than
 *   surfaced entries). Threading the runner totals through preserves
 *   fidelity.
 * - `branchCoverage` and `declarationCoverage` are deliberately left
 *   `undefined`: AL.Runner does not currently emit branch or declaration
 *   data.
 * - Per-statement details are stored in a module-private `WeakMap`
 *   (`detailsByFc`) and retrieved via `getDetails(fc)`. This avoids the
 *   previous runtime-property cast and keeps the adapter API typed.
 * - A file listed more than once becomes one entry: see `mergeFiles`.
 * - `statements` is optional (absent on AL.Runner < 2.7.0). When absent,
 *   `getDetails` returns an empty array — there is no fallback to
 *   `lines[]`-derived details; the file still reports summary coverage via
 *   `totalStatements`/`hitStatements`, but with no per-statement detail.
 */
export function toVsCodeCoverage(input: FileCoverage[], perTest: TestItemCoverage[] = []): vscode.FileCoverage[] {
  return mergeFiles(input).map(fc => {
    // The tests that ran a statement of this file. VS Code older than 1.96 ignores them.
    const tests = perTest
      .map(t => ({ item: t.item, statements: t.coverage.find(c => c.file === fc.file)?.statements ?? [] }))
      .filter(t => t.statements.length > 0);
    const fileCoverage = new vscode.FileCoverage(
      vscode.Uri.file(fc.file),
      // v3 sends no counts; the full statement table has them.
      new vscode.TestCoverageCount(
        fc.hitStatements ?? (fc.statements ?? []).filter(s => s.hits > 0).length,
        fc.totalStatements ?? (fc.statements ?? []).length,
      ),
      undefined,
      undefined,
      tests.length > 0 ? tests.map(t => t.item) : undefined,
    );
    detailsByFc.set(fileCoverage, toDetails(fc.statements ?? []));
    detailsByTest.set(fileCoverage, new Map(tests.map(t => [t.item.id, toDetails(t.statements)])));
    return fileCoverage;
  });
}

/**
 * One entry per file. A file that several apps' results list (a dependency of each) gets the hits of all of them:
 * VS Code keeps one FileCoverage per file and run, so a second one would replace the first.
 */
function mergeFiles(input: FileCoverage[]): FileCoverage[] {
  const byFile = new Map<string, FileCoverage[]>();
  for (const fc of input) { byFile.set(fc.file, [...(byFile.get(fc.file) ?? []), fc]); }
  return [...byFile.values()].map(group => {
    if (group.length === 1) { return group[0]; }
    // By position: the same text was compiled each time, but nothing says its statement ids are the same.
    const statements = new Map<string, StatementRecord>();
    for (const s of group.flatMap(fc => fc.statements ?? [])) {
      const key = `${s.line}:${s.column}`;
      const seen = statements.get(key);
      statements.set(key, seen ? { ...seen, hits: seen.hits + s.hits } : s);
    }
    if (statements.size > 0) { return { file: group[0].file, statements: [...statements.values()] }; }
    // Counts only, from a runner without statement tables: the higher ones.
    return group.reduce((a, b) => ((b.hitStatements ?? 0) > (a.hitStatements ?? 0) ? b : a));
  });
}

/** One Range per statement with its own count, so several statements on one line render apart. */
function toDetails(statements: StatementRecord[]): vscode.StatementCoverage[] {
  return statements.map(s => {
    const startLine = s.line - 1;
    const startCol = s.column - 1;
    // The end only when both parts are there: half a pair would give a nonsense range.
    const hasFullEnd = s.endLine !== undefined && s.endColumn !== undefined;
    const endLine = hasFullEnd ? s.endLine! - 1 : startLine;
    const endCol = hasFullEnd ? s.endColumn! - 1 : startCol;
    return new vscode.StatementCoverage(
      s.hits,
      new vscode.Range(new vscode.Position(startLine, startCol), new vscode.Position(endLine, endCol)),
    );
  });
}

/** What one test ran of a `FileCoverage` of {@link toVsCodeCoverage}; undefined when it ran none of it. */
export function getDetailsForTest(fc: vscode.FileCoverage, item: vscode.TestItem): vscode.StatementCoverage[] | undefined {
  return detailsByTest.get(fc)?.get(item.id);
}

/**
 * Retrieve the per-statement detail array for a `FileCoverage` produced by
 * {@link toVsCodeCoverage}.
 *
 * Returns `undefined` if the supplied `FileCoverage` did not originate
 * from this adapter (e.g. it was constructed elsewhere). The
 * `TestController.loadDetailedCoverage` callback uses this to return
 * details VS Code asks for on demand.
 */
export function getDetails(fc: vscode.FileCoverage): vscode.StatementCoverage[] | undefined {
  return detailsByFc.get(fc);
}
