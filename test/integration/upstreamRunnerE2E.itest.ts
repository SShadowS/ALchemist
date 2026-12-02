import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DecorationManager } from '../../src/editor/decorations';
import { IterationStore } from '../../src/iteration/iterationStore';
import { ServerProcess } from '../../src/execution/serverProcess';
import { ServerExecutionEngine } from '../../src/execution/serverExecutionEngine';
import { prepareScratchApp } from '../../src/scratch/scratchManager';
import { resolveReleasedRunner } from '../helpers/releasedRunner';

/**
 * TRUE end-to-end: spawns the RELEASED AL.Runner, runs a loop scratch bundle through
 * the same ServerProcess -> ServerExecutionEngine.executeScratch path the extension
 * uses, then drives the real DecorationManager against a real editor. Proves — without
 * any manual clicking — that the iterations wire renders inline messages and
 * per-iteration stepping values in VS Code.
 *
 * This used to pin a local fork worktree, so it validated a binary no user runs and
 * skipped silently once that worktree was gone. A missing runner now fails loudly.
 */
const APP_ROOT = path.resolve(__dirname, '../../../');

const LOOP_AL = `codeunit 50390 LoopScratch
{
    trigger OnRun()
    var
        i: Integer;
        total: Integer;
    begin
        total := 0;
        for i := 1 to 3 do begin
            total += i;
            Message('sum=' + Format(total));
        end;
    end;
}
`;

function wrapEditor(real: any, calls: { type: any; ranges: any[] }[]): any {
  return {
    document: real.document,
    selection: real.selection,
    visibleRanges: real.visibleRanges,
    options: real.options,
    setDecorations: (type: any, ranges: any[]) => calls.push({ type, ranges }),
  };
}

function lineOf(doc: any, needle: string): number {
  for (let i = 0; i < doc.lineCount; i++) {
    if (doc.lineAt(i).text.includes(needle)) { return i; } // 0-indexed
  }
  throw new Error(`line containing "${needle}" not found`);
}

suite('Integration — the released AL.Runner renders inline in VS Code', function () {
  this.timeout(60000); // spawning AL.Runner + BC artifact load is slow the first time

  let bundleDir: string;
  let alFile: string;
  let engine: ServerExecutionEngine | undefined;
  let runnerPath: string;

  suiteSetup(function () {
    runnerPath = resolveReleasedRunner(); // throws loudly when absent
    bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-e2e-'));
    alFile = path.join(bundleDir, 'LoopScratch.al');
    fs.writeFileSync(alFile, LOOP_AL, 'utf8');
  });

  suiteTeardown(async () => {
    if (engine) { await engine.dispose(); }
    // Best-effort: on Windows the runner/editor can still hold the bundle handle
    // for a beat after dispose, so a lingering EPERM must not fail the suite.
    // The OS reclaims the temp dir regardless.
    if (bundleDir) {
      try {
        fs.rmSync(bundleDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      } catch { /* leave it for the OS temp sweep */ }
    }
  });

  test('executeScratch through the real runner paints messages and per-iteration values', async () => {
    const vscode = require('vscode');
    engine = new ServerExecutionEngine(new ServerProcess({ runnerPath }));

    const result = await engine.executeScratch({
      // As the extension runs a scratch file: v3 takes app folders, so the folder gets an app.json.
      sourcePaths: prepareScratchApp(alFile),
      captureValues: true,
      iterationTracking: true,
    });

    // --- Wire: the live runner produced the tagged upstream shape. ---
    assert.strictEqual(result.mode, 'scratch');
    assert.strictEqual(result.exitCode, 0, `runner failed: ${result.stderrOutput?.join('\n')}`);
    assert.deepStrictEqual(result.messages, ['sum=1', 'sum=3', 'sum=6']);
    assert.ok(result.iterations && result.iterations.length === 1, 'one loop expected');
    assert.strictEqual(result.iterations![0].iterationCount, 3);

    // --- Render: real DecorationManager against a real editor. ---
    const doc = await vscode.workspace.openTextDocument(alFile);
    const realEditor = await vscode.window.showTextDocument(doc);
    const calls: { type: any; ranges: any[] }[] = [];
    const editor = wrapEditor(realEditor, calls);
    const dm = new DecorationManager(APP_ROOT);
    const messageType = (dm as any).messageDecorationType;
    const captureType = (dm as any).capturedValueDecorationType;

    dm.setScratchResult(result, doc.uri.fsPath, bundleDir);
    dm.paint(editor);

    const msgLine = lineOf(doc, "Message('sum=");
    const msgDecos = calls.filter(c => c.type === messageType).flatMap(c => c.ranges);
    const onMsgLine = msgDecos.find(d => d.range.start.line === msgLine);
    assert.ok(onMsgLine, `expected an inline message decoration on the Message() line ${msgLine + 1}`);
    assert.ok(
      String(onMsgLine.renderOptions.after.contentText).includes('sum='),
      `message decoration should carry the Message() text; got "${onMsgLine.renderOptions.after.contentText}"`,
    );

    // --- Captures: grouping + provenance. Relocated from the runtime smoke suite,
    //     which can no longer assert these: upstream supports captureValues on
    //     `execute` only, so a `runtests`-driven run reports none. See
    //     docs/superpowers/specs/2026-09-10-runner-runtests-captures-iterations.md
    const totalCaptures = result.capturedValues.filter(
      cv => cv.variableName.toLowerCase() === 'total');
    assert.strictEqual(
      totalCaptures.length, 4,
      `expected 4 'total' captures (1 init + 3 loop iterations); got ${totalCaptures.length}. ` +
      'If fewer, capture grouping regressed back to a dedup-to-last form.',
    );
    // Note: per-capture provenance is NOT asserted here. The released runner emits
    // capturedValues as {scopeName, statementId, variableName, value} with no
    // alSourceFile — file provenance comes from loops[].file / coverage instead.
    // The old smoke assertion on alSourceFile only held for the retired fork.
    const dmCaptures = dm.getValueSource(doc.uri.fsPath)?.captures ?? [];
    assert.ok(dmCaptures.length > 0, 'DecorationManager must hold the captures of the scratch run');
    assert.ok(
      dmCaptures.some(cv => cv.variableName.toLowerCase() === 'total'),
      'DecorationManager captures must include the loop accumulator',
    );

    // --- Iterations: load the store and step to pass 2. ---
    const store = new IterationStore();
    store.load(result.iterations!, bundleDir);
    const loop = store.getLoops()[0];
    assert.strictEqual(store.isNavigable(loop.loopId), true);
    const step = store.setIteration(loop.loopId, 2);
    assert.ok(step, 'pass 2 must resolve to a step');
    assert.strictEqual(step!.capturedValues.get('i'), '2', 'i is 2 in pass 2');
    assert.strictEqual(step!.capturedValues.get('total'), '3', 'total is 3 in pass 2');

    calls.length = 0;
    dm.applyIterationView(editor, step!, store.getChangedValues(loop.loopId, 2), 0, {
      start: loop.loopLine,
      end: loop.loopEndLine,
    });
    const forLine = lineOf(doc, 'for i :=');
    const capDecos = calls.filter(c => c.type === captureType).flatMap(c => c.ranges);
    const onForLine = capDecos.find(d => d.range.start.line === forLine);
    assert.ok(onForLine, `expected a per-iteration captured-value decoration on the for line ${forLine + 1}`);
    assert.ok(
      String(onForLine.renderOptions.after.contentText).includes('2'),
      `loop-variable decoration should show i = 2 for pass 2; got "${onForLine.renderOptions.after.contentText}"`,
    );
  });
});
