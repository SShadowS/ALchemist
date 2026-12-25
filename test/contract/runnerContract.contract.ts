import * as assert from 'assert';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Contract test for AL Runner v3's `serve`: what `execute` accepts as
 * `sourcePaths`, and the `runTests` wire ALchemist reads. It talks to the
 * binary only, never to ALchemist's client code, so an upstream change breaks
 * a test here instead of a user's run.
 *
 * Runner: `ALCHEMIST_RUNNER_PATH`, else the first `al-runner` on PATH.
 * Skips when there is none.
 */

const PARITY_APP_DIR = path.resolve(__dirname, '../../../test/fixtures/parity-loop-fixture');

const PROBE_APP_DIR = path.resolve(__dirname, '../../../test/fixtures/v3-probe');

const SCRATCH_CODEUNIT =
  'codeunit 50000 Scratch\n' +
  '{\n' +
  '    trigger OnRun()\n' +
  "    begin\n" +
  "        Message('x');\n" +
  '    end;\n' +
  '}\n';

/** v3 `execute` takes app folders: a folder of .al files needs an app.json. */
function writeScratchApp(dir: string, id: string, dependencies: object[] = []): void {
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({
    id, name: `Scratch ${id.slice(-1)}`, publisher: 'ALchemist', version: '1.0.0.0',
    idRanges: [{ from: 50000, to: 50099 }], runtime: '12.0', dependencies,
  }));
  fs.writeFileSync(path.join(dir, 'Scratch.al'), SCRATCH_CODEUNIT);
}

/**
 * Resolve `al-runner` from PATH the same way a user's shell would
 * (`where`/`which`), independent of ALchemist's own AlRunnerManager —
 * this suite must pin the CLI's contract, not our resolution logic.
 * Returns the absolute path to the executable, or undefined if not found.
 */
function resolveOnPath(): string | undefined {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const out = cp.execSync(`${cmd} al-runner`, { encoding: 'utf8' });
    const first = out.trim().split(/\r?\n/)[0]?.trim();
    return first || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Minimal NDJSON client for AL.Runner's `--server` mode: one request in
 * flight at a time, resolving with the first complete JSON line emitted
 * after the request is written. `execute` never streams intermediate
 * events (see serverProcess.ts's "executeScratch does not pass onEvent"
 * contract) — one line in, one line out.
 *
 * Deliberately independent of the production ServerProcess class: this
 * suite exists to verify the runner's own behavior, not ours.
 */
class ContractServerClient {
  private readonly proc: cp.ChildProcessWithoutNullStreams;
  private buffer = '';
  private readonly lineQueue: string[] = [];
  private readonly waiters: Array<(line: string) => void> = [];

  constructor(runnerPath: string, cwd: string) {
    this.proc = cp.spawn(runnerPath, ['serve'], { cwd, env: { ...process.env, ALRUNNER_NO_PATH_NOTE: '1' } });
    this.proc.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
  }

  private onData(chunk: Buffer): void {
    this.buffer += chunk.toString();
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      const waiter = this.waiters.shift();
      if (waiter) { waiter(line); } else { this.lineQueue.push(line); }
    }
  }

  private nextLine(timeoutMs: number): Promise<string> {
    const queued = this.lineQueue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms waiting for a server line`)), timeoutMs);
      this.waiters.push((line) => { clearTimeout(timer); resolve(line); });
    });
  }

  async waitForReady(timeoutMs: number): Promise<void> {
    const line = await this.nextLine(timeoutMs);
    const obj: unknown = JSON.parse(line);
    if (!obj || typeof obj !== 'object' || (obj as { ready?: unknown }).ready !== true) {
      throw new Error(`expected {"ready":true} as the server's first line, got: ${line}`);
    }
  }

  /** Send one `execute` request; returns the parsed terminal response. */
  async send(payload: object, timeoutMs = 20_000): Promise<any> {
    this.proc.stdin.write(JSON.stringify(payload) + '\n');
    const line = await this.nextLine(timeoutMs);
    return JSON.parse(line);
  }

  /** Send `runTests`; returns every line up to and including the summary (or an error line). `onLine` sees each as it comes. */
  async sendStream(payload: object, timeoutMs = 60_000, onLine?: (line: any) => void): Promise<any[]> {
    this.write(payload);
    const lines: any[] = [];
    for (;;) {
      const obj = JSON.parse(await this.nextLine(timeoutMs));
      lines.push(obj);
      onLine?.(obj);
      if (obj.type === 'summary' || obj.error) return lines;
    }
  }

  /** Writes one request without waiting for its answer. */
  write(payload: object): void {
    this.proc.stdin.write(JSON.stringify(payload) + '\n');
  }

  async shutdown(): Promise<void> {
    try {
      this.proc.stdin.write(JSON.stringify({ command: 'shutdown' }) + '\n');
    } catch {
      // best-effort — process may already be gone
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        try { this.proc.kill('SIGKILL'); } catch { /* ignore */ }
        resolve();
      }, 3000);
      this.proc.once('exit', () => { clearTimeout(t); resolve(); });
    });
  }
}

const RUNNER = process.env.ALCHEMIST_RUNNER_PATH || resolveOnPath();

/** What the runner says it can do; empty for a runner without `capabilities`. */
let caps = new Set<string>();

/** Skips a test that pins the old answer when the runner has `name`. */
function lacks(ctx: Mocha.Context, name: string): void {
  if (caps.has(name)) { ctx.skip(); }
}

/** Skips a test of a newer feature when the runner does not have `name`. */
function needs(ctx: Mocha.Context, name: string): void {
  if (!caps.has(name)) { ctx.skip(); }
}

/** Scratch code whose line 7, column 23 does not parse. */
const BROKEN_INLINE = 'codeunit 50000 Scratch\n{\n    trigger OnRun()\n    var\n        total: Integer;\n    begin\n        total := 40 + ;\n    end;\n}\n';

suite('AL Runner v3 contract — serve execute / sourcePaths', function () {
  this.timeout(120_000);

  if (!RUNNER) {
    test.skip('al-runner not found on PATH; skipping contract suite', () => {});
    return;
  }

  let tmpRoot: string;
  let bundleDir: string;
  let emptyDir: string;
  let spacedDir: string;
  let client: ContractServerClient;

  suiteSetup(async function () {
    this.timeout(30_000);

    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'alchemist-contract-'));

    bundleDir = path.join(tmpRoot, 'bundle');
    fs.mkdirSync(bundleDir, { recursive: true });
    writeScratchApp(bundleDir, '11111111-0000-0000-0000-000000000001');

    emptyDir = path.join(tmpRoot, 'empty');
    fs.mkdirSync(emptyDir, { recursive: true });

    spacedDir = path.join(tmpRoot, 'has space in it');
    fs.mkdirSync(spacedDir, { recursive: true });
    writeScratchApp(spacedDir, '11111111-0000-0000-0000-000000000002');

    assert.ok(
      fs.existsSync(PARITY_APP_DIR),
      `parity-loop-fixture must exist at ${PARITY_APP_DIR} for the two-entry sourcePaths case`,
    );

    // One process for the whole suite. Server startup (BC engine init)
    // dominates the runtime — cheap with warm artifacts, far slower on a
    // cold cache — so spawning per-test would make this suite unusable.
    // cwd is the tmp root so the "relative path" case below resolves
    // against a known directory.
    client = new ContractServerClient(RUNNER, tmpRoot);
    await client.waitForReady(20_000);
    caps = new Set<string>((await client.send({ command: 'capabilities' })).capabilities ?? []);
  });

  suiteTeardown(async function () {
    this.timeout(10_000);
    if (client) { await client.shutdown(); }
    if (tmpRoot) { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
  });

  // How ALchemist tells which newer features a runner has (#10243).
  test('`capabilities` names what the runner can do, or is an unknown command', async () => {
    const res = await client.send({ command: 'capabilities' });
    if (res.type !== 'capabilities') {
      assert.match(res.error, /^unknown command `capabilities`/, JSON.stringify(res));
      return;
    }
    assert.strictEqual(res.protocolVersion, 2);
    assert.ok(Array.isArray(res.capabilities) && res.capabilities.every((c: unknown) => typeof c === 'string'), JSON.stringify(res));
    const extra = await client.send({ command: 'capabilities', x: 1 });
    assert.match(extra.error, /unknown field `x` for capabilities/, JSON.stringify(extra));
  });

  // --- ACCEPTED shapes (must all be an existing directory) ---

  test('absolute path, native backslashes → exitCode 0', async () => {
    const res = await client.send({ command: 'execute', sourcePaths: [bundleDir], captureValues: true });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
  });

  test('absolute path, forward slashes → exitCode 0', async () => {
    const forwardSlashed = bundleDir.replace(/\\/g, '/');
    const res = await client.send({ command: 'execute', sourcePaths: [forwardSlashed], captureValues: true });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
  });

  test('trailing path separator → exitCode 0', async () => {
    const res = await client.send({ command: 'execute', sourcePaths: [bundleDir + path.sep], captureValues: true });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
  });

  test('unnormalised dot-segments (..) → exitCode 0', async () => {
    // Built via string concatenation, NOT path.join/path.resolve — both
    // normalize away ".." segments, which would defeat the point of this
    // case (the runner must tolerate an unnormalized path itself).
    const dotted = `${tmpRoot}${path.sep}bundle${path.sep}..${path.sep}bundle`;
    assert.ok(dotted.includes('..'), 'test bug: path got normalized before reaching the runner');
    const res = await client.send({ command: 'execute', sourcePaths: [dotted], captureValues: true });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
  });

  test('lowercased drive letter → exitCode 0', async function () {
    if (process.platform !== 'win32') { this.skip(); return; }
    const lowered = bundleDir.charAt(0).toLowerCase() + bundleDir.slice(1);
    const res = await client.send({ command: 'execute', sourcePaths: [lowered], captureValues: true });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
  });

  test('path containing spaces → exitCode 0', async () => {
    const res = await client.send({ command: 'execute', sourcePaths: [spacedDir], captureValues: true });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
  });

  test("relative path resolves against the runner's own cwd → exitCode 0", async () => {
    // The shared server process was spawned with cwd = tmpRoot, so a bare
    // "bundle" (no path separators) must resolve to tmpRoot/bundle.
    const res = await client.send({ command: 'execute', sourcePaths: ['bundle'], captureValues: true });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
  });

  test('a directory without app.json is rejected', async () => {
    const res = await client.send({ command: 'execute', sourcePaths: [emptyDir], captureValues: true });
    assert.match(res.error, /needs an app.json/, JSON.stringify(res));
  });

  test('two entries [appDir, scratchBundleDir] → exitCode 0, both codeunits run', async () => {
    const res = await client.send({
      command: 'execute',
      sourcePaths: [PARITY_APP_DIR, bundleDir],
      captureValues: true,
    });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
    // Only codeunits with an OnRun trigger run; the app has none.
    assert.deepStrictEqual(res.tests?.map((t: any) => t.name), ['Codeunit50000.OnRun'], JSON.stringify(res.tests));
  });

  test('project-aware scratch: a scratch app calls an object of the app beside it', async () => {
    const ctxDir = path.join(tmpRoot, 'ctx');
    fs.mkdirSync(ctxDir);
    // Without the dependency the call is refused: "codeunit `ParityCU` is outside the workspace".
    writeScratchApp(ctxDir, '11111111-0000-0000-0000-000000000003', [
      { id: '11223344-5566-7788-99aa-bbccddeeff00', name: 'ParityFixture', publisher: 'ALchemist', version: '1.0.0.0' },
    ]);
    fs.writeFileSync(path.join(ctxDir, 'Scratch.al'),
      'codeunit 50001 CtxScratch\n{\n    trigger OnRun()\n    var\n        cu: Codeunit ParityCU;\n    begin\n' +
      "        if cu.DoLoop() <> 15 then Error('wrong');\n    end;\n}\n");
    const res = await client.send({ command: 'execute', sourcePaths: [PARITY_APP_DIR, ctxDir], captureValues: true });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
  });

  // --- runTests wire (the shapes test/fixtures/v3-wire was recorded from) ---

  test('runtests streams test lines with captures and loops, then a v2 summary', async () => {
    const lines = await client.sendStream({
      command: 'runtests', sourcePaths: [PROBE_APP_DIR], captureValues: true, iterationTracking: true, coverage: 'hit',
    });
    const summary = lines[lines.length - 1];
    assert.strictEqual(summary.type, 'summary', JSON.stringify(summary));
    assert.strictEqual(summary.protocolVersion, 2);
    assert.deepStrictEqual(
      [summary.total, summary.passed, summary.failed, summary.notRun, summary.exitCode], [4, 2, 2, 0, 1]);

    const tests = lines.filter(l => l.type === 'test');
    const loopTest = tests.find(t => t.method === 'RunsLoop');
    assert.strictEqual(loopTest.codeunit, 50301);
    assert.strictEqual(loopTest.name, 'Codeunit50301.RunsLoop');
    assert.strictEqual(loopTest.loops.length, 4, 'one outer loop instance plus three inner ones');
    assert.strictEqual(loopTest.loops[1].parentLoop, loopTest.loops[0].id);

    // A capture has its own file and line (#9986), and its statementId is in the coverage table.
    const covered = new Set(summary.coverage.flatMap((f: any) => f.statements.map((s: any) => s.id)));
    for (const t of tests) {
      for (const cv of t.capturedValues) {
        assert.ok(covered.has(cv.statementId), `statement ${cv.statementId} of ${t.name} missing from coverage`);
        assert.match(cv.file, /v3-probe\/src\/(Lib|Tests)\.al$/);
        assert.ok(cv.line > 0);
      }
    }

    // Message() calls are on the test line, tagged like a capture (#9984), also the one nobody handled.
    const messages = tests.find(t => t.method === 'Messages').messages;
    assert.deepStrictEqual(messages.map((m: any) => [m.text, m.line, m.iteration]), [['M1', 30, 1], ['M2', 30, 2]]);
    assert.match(messages[0].file, /v3-probe\/src\/Tests\.al$/);
    assert.deepStrictEqual(tests.find(t => t.method === 'UnhandledMessage').messages.map((m: any) => m.text), ['nobody listens']);

    const failed = tests.find(t => t.method === 'Fails');
    assert.strictEqual(failed.status, 'fail');
    assert.strictEqual(failed.message, 'boom 5');
    assert.match(failed.stackFrames[0], /^"ProbeLib"\(CodeUnit 50300\)\.Boom line 2 /);  });

  test('runSelectedOnly with the complement excluded runs one test', async () => {
    const lines = await client.sendStream({
      command: 'runtests', sourcePaths: [PROBE_APP_DIR], runSelectedOnly: true,
      excludeTestsExact: ['Codeunit50301.RunsLoop', 'Codeunit50301.Fails', 'Codeunit50301.UnhandledMessage'],
    });
    assert.deepStrictEqual(lines.filter(l => l.type === 'test').map(l => l.method), ['Messages']);
  });

  // #10248: the selection by its own names.
  test('`testsExact` with runSelectedOnly runs exactly those tests; one that matches nothing is exit 6', async function () {
    needs(this, 'testsExact');
    const lines = await client.sendStream({
      command: 'runtests', sourcePaths: [PROBE_APP_DIR], testsExact: ['Codeunit50301.Messages'], runSelectedOnly: true,
    });
    assert.deepStrictEqual(lines.filter(l => l.type === 'test').map(l => l.name), ['Codeunit50301.Messages']);
    assert.strictEqual(lines[lines.length - 1].total, 1);
    const none = await client.sendStream({ command: 'runtests', sourcePaths: [PROBE_APP_DIR], testsExact: ['nosuch'], runSelectedOnly: true });
    const summary = none[none.length - 1];
    assert.strictEqual(summary.exitCode, 6, JSON.stringify(summary));
    assert.deepStrictEqual(summary.warnings, ['the selection matches no test']);
  });

  test('a runner without `testsExact` refuses the field', async function () {
    lacks(this, 'testsExact');
    const lines = await client.sendStream({ command: 'runtests', sourcePaths: [PROBE_APP_DIR], testsExact: ['Codeunit50301.Messages'], runSelectedOnly: true });
    assert.match(lines[0].error, /unknown field `testsExact` for runTests/, JSON.stringify(lines));
  });

  // #9985: where a failed test failed, and its frames.
  test('a failed test has `frames` with positions, innermost first; a passing one has none', async function () {
    needs(this, 'testLineFrames');
    const tests = (await client.sendStream({ command: 'runtests', sourcePaths: [PROBE_APP_DIR] })).filter(l => l.type === 'test');
    const failed = tests.find(t => t.method === 'Fails');
    assert.strictEqual(failed.frames.length, failed.stackFrames.length);
    const { file, line, column, ...rest } = failed.frames[0];
    assert.deepStrictEqual(rest, { name: 'ProbeLib.Boom', objectType: 'CodeUnit', objectId: 50300, routine: 'Boom' });
    assert.match(file, /v3-probe\/src\/Lib\.al$/);
    // Lib.al line 19: `        Error('boom %1', 5);`
    assert.deepStrictEqual([line, column], [19, 9]);
    assert.strictEqual(tests.find(t => t.method === 'RunsLoop').frames, undefined);

    const res = await client.send({ command: 'execute', code: 'codeunit 50000 Scratch\n{\n    trigger OnRun()\n    begin\n        Error(\'boom\');\n    end;\n}\n' });
    const [frame] = res.tests[0].frames;
    assert.match(frame.file, /al-runner-execute-[^/]+\/Inline\.al$/);
    assert.deepStrictEqual([frame.name, frame.line, frame.column], ['Scratch.OnRun', 5, 9]);
  });

  test('a runner without `testLineFrames` sends a failed test without `frames`', async function () {
    lacks(this, 'testLineFrames');
    const tests = (await client.sendStream({ command: 'runtests', sourcePaths: [PROBE_APP_DIR] })).filter(l => l.type === 'test');
    const failed = tests.find(t => t.method === 'Fails');
    assert.strictEqual(failed.status, 'fail');
    assert.strictEqual(failed.frames, undefined);
  });

  // The record timeline: what a test wrote, loaded and rolled back, in the order it ran.
  const RECORD_TESTS = [
    'codeunit 50011 "Rec Tests"', '{', '    Subtype = Test;', '',
    '    [Test]', '    procedure Writes()', '    var', '        L: Record "Rec Line";', '    begin',
    "        L.\"No.\" := 'A';", '        L.Amount := 100;', '        L.Insert(false);', '        L.Amount := 90;', '        L.Modify(true);',
    "        if L.Get('NONE') then;", "        L.Get('A');", '        L.Delete(false);', '    end;', '',
    '    [Test]', '    procedure RollsBack()', '    var', '        L: Record "Rec Line";', '    begin',
    "        L.\"No.\" := 'B';", '        L.Insert(false);', "        asserterror Error('boom');", '    end;', '}', '',
  ];
  /** 1-based line of the one statement that contains `text`. */
  const recordLine = (text: string) => RECORD_TESTS.findIndex(l => l.includes(text)) + 1;
  const writeRecordApp = () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'records-'));
    writeScratchApp(dir, '82220000-0000-0000-0000-000000000013');
    fs.writeFileSync(path.join(dir, 'Line.al'),
      'table 50010 "Rec Line"\n{\n    fields\n    {\n        field(1; "No."; Code[20]) { }\n        field(2; Amount; Decimal) { }\n    }\n    keys { key(PK; "No.") { Clustered = true; } }\n}\n');
    fs.writeFileSync(path.join(dir, 'Tests.al'), RECORD_TESTS.join('\n'));
    return dir;
  };

  test('`recordEvents`: each test line has its writes, loads and transaction ends in order, placed in the code', async function () {
    for (const c of ['recordWrites', 'recordLoads', 'recordTransactionEnds']) { needs(this, c); }
    const dir = writeRecordApp();
    const lines = await client.sendStream({ command: 'runtests', sourcePaths: [dir], captureValues: true, recordEvents: true });
    assert.strictEqual(lines[lines.length - 1].passed, 2, JSON.stringify(lines));
    const tests = lines.filter(l => l.type === 'test');
    const table = { id: 50010, name: 'Rec Line' };
    const key = (value: string) => [{ id: 1, name: 'No.', value }];
    const file = path.join(dir, 'Tests.al').replace(/\\/g, '/');
    /** An event without the two numbers the runner picks; they are checked on their own. */
    const pinned = (t: any) => t.recordEvents.map(({ seq, statementId, ...rest }: any) => {
      assert.ok(Number.isInteger(seq) && Number.isInteger(statementId), JSON.stringify({ seq, statementId }));
      return rest;
    });
    const place = (scopeName: string, text: string) => ({ file, line: recordLine(text), column: 9, scopeName });
    const row = (text: string, value: string) => ({ ...place('Writes', text), table, temporary: false, key: key(value), variableName: 'L' });

    const writes = tests.find(t => t.method === 'Writes');
    assert.deepStrictEqual(pinned(writes), [
      { ...row('L.Insert', 'A'), kind: 'write', operation: 'insert', ok: true, runTrigger: false, fields: [{ id: 2, name: 'Amount', after: 100 }] },
      { ...row('L.Modify', 'A'), kind: 'write', operation: 'modify', ok: true, runTrigger: true, fields: [{ id: 2, name: 'Amount', before: 100, after: 90 }] },
      // A Get that finds nothing: the key asked for.
      { ...row("Get('NONE')", 'NONE'), kind: 'load', operation: 'load', found: false },
      { ...row("L.Get('A')", 'A'), kind: 'load', operation: 'load', found: true },
      { ...row('L.Delete', 'A'), kind: 'write', operation: 'delete', ok: true, runTrigger: false, fields: [{ id: 2, name: 'Amount', before: 90 }] },
    ]);
    const seqs = writes.recordEvents.map((e: any) => e.seq);
    assert.deepStrictEqual(seqs, [...seqs].sort((a, b) => a - b), 'in the order they ran');
    // `seq` is shared with the captures: no number twice.
    const captureSeqs = writes.capturedValues.map((cv: any) => cv.seq);
    assert.ok(captureSeqs.every(Number.isInteger), JSON.stringify(writes.capturedValues[0]));
    assert.strictEqual(new Set([...seqs, ...captureSeqs]).size, seqs.length + captureSeqs.length);

    // A rollback names the writes it took back by their seq.
    const rolled = tests.find(t => t.method === 'RollsBack');
    const [insert, rollback] = rolled.recordEvents;
    assert.deepStrictEqual([insert.kind, insert.operation, insert.key], ['write', 'insert', key('B')]);
    assert.deepStrictEqual(pinned(rolled)[1],
      { ...place('RollsBack', 'asserterror'), kind: 'transactionEnd', operation: 'rollback', by: 'assertError', undone: [insert.seq] });
    assert.strictEqual(rolled.recordEvents.length, 2);
    assert.ok(rollback.seq > insert.seq);

    // Nothing was cut, so no flag.
    for (const t of tests) {
      for (const flag of ['recordEventsTruncated', 'recordLoadsTruncated', 'transactionEndsTruncated']) { assert.strictEqual(t[flag], undefined, flag); }
    }
  });

  test('`recordEvents` is only on a line of a request that asks, and `execute` has it per test', async function () {
    needs(this, 'recordWrites');
    const plain = await client.sendStream({ command: 'runtests', sourcePaths: [writeRecordApp()], captureValues: true });
    for (const t of plain.filter(l => l.type === 'test')) { assert.ok(!('recordEvents' in t), JSON.stringify(t)); }
    const res = await client.send({ command: 'execute', code: SCRATCH_CODEUNIT, captureValues: true, recordEvents: true });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
    assert.deepStrictEqual(res.tests.map((t: any) => t.recordEvents), [[]]);
    assert.strictEqual(res.recordEvents, undefined);
  });

  test('a runner without a record capability refuses `recordEvents`', async function () {
    for (const c of ['recordWrites', 'recordLoads', 'recordTransactionEnds']) { lacks(this, c); }
    const lines = await client.sendStream({ command: 'runtests', sourcePaths: [PROBE_APP_DIR], recordEvents: true });
    assert.match(lines[0].error, /unknown field `recordEvents` for runTests/, JSON.stringify(lines));
  });

  // #10247: Stop ends the running test.
  test('a cancel stops the running test at once: not run, later tests get no line, the server lives on', async function () {
    needs(this, 'cancelStopsRunningTest');
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'cancel-'));
    writeScratchApp(dir, '82220000-0000-0000-0000-000000000010');
    fs.writeFileSync(path.join(dir, 'Tests.al'),
      'codeunit 50900 "Cancel Probe Tests"\n{\n    Subtype = Test;\n\n    [Test]\n    procedure A_Slow()\n    var\n        i: Integer;\n        x: Integer;\n    begin\n' +
      '        for i := 1 to 200000000 do\n            x += 1;\n    end;\n\n    [Test]\n    procedure B_Quick()\n    begin\n    end;\n}\n');
    const lines = await client.sendStream(
      { command: 'runtests', sourcePaths: [dir], announceStart: true, testTimeoutSecs: 0 }, 60_000,
      l => { if (l.type === 'started') { client.write({ command: 'cancel' }); } },
    );
    assert.ok(lines.some(l => l.type === 'ack' && l.command === 'cancel' && l.noop === false), JSON.stringify(lines));
    const tests = lines.filter(l => l.type === 'test');
    assert.deepStrictEqual(tests.map(t => t.method), ['A_Slow'], JSON.stringify(tests));
    assert.deepStrictEqual([tests[0].status, tests[0].notRun, tests[0].message], ['error', true, 'NotRun: out-of-scope: cancelled']);
    const summary = lines[lines.length - 1];
    assert.deepStrictEqual([summary.cancelled, summary.exitCode, summary.notRun, summary.passed], [true, 130, 1, 0], JSON.stringify(summary));
    const after = await client.send({ command: 'execute', code: SCRATCH_CODEUNIT });
    assert.strictEqual(after.exitCode, 0, JSON.stringify(after));
  });

  test('execute takes "coverage": "hit" (#9983)', async () => {
    const res = await client.send({ command: 'execute', code: SCRATCH_CODEUNIT, coverage: 'hit' });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
    assert.ok(res.coverage[0].statements.every((s: any) => s.hits > 0));
  });

  test('`code` alone (inline source, no sourcePaths) → exitCode 0', async () => {
    const res = await client.send({ command: 'execute', code: SCRATCH_CODEUNIT, captureValues: true });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
  });

  // --- REJECTED shapes ---

  test('REGRESSION GUARD: a .al FILE path is rejected', async () => {
    // Plan E5 shipped precisely because scratch mode passed a .al FILE path
    // here instead of its containing directory. If AL.Runner ever again
    // accepts a file path (or changes the error shape), this must fail
    // loudly rather than the regression only surfacing as a silent
    // production failure again.
    const filePath = path.join(bundleDir, 'Scratch.al');
    const res = await client.send({ command: 'execute', sourcePaths: [filePath], captureValues: true });
    assert.strictEqual(typeof res.error, 'string', `expected an error response, got: ${JSON.stringify(res)}`);
    assert.match(res.error, /not a ZIP archive/);
    assert.ok(res.error.includes(filePath), 'error message must name the offending path');
  });

  test('a nonexistent directory is rejected', async () => {
    const missing = path.join(tmpRoot, 'does-not-exist-xyz');
    const res = await client.send({ command: 'execute', sourcePaths: [missing], captureValues: true });
    assert.strictEqual(typeof res.error, 'string', `expected an error response, got: ${JSON.stringify(res)}`);
    assert.match(res.error, /no such file or folder/);
  });

  // What ALchemist turns into Problems.
  test('an app that does not compile: exit 3 and `compilationErrors` with `<file>(line,column): error: text`', async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'broken-'));
    writeScratchApp(dir, '82220000-0000-0000-0000-00000000000b');
    fs.writeFileSync(path.join(dir, 'Scratch.al'), 'codeunit 50000 Scratch\n{\n    trigger OnRun()\n    begin\n        Message(;\n    end;\n}\n');
    // A test codeunit, so 3.0.0-alpha.17 reports the errors too (#10252 is the test below).
    fs.writeFileSync(path.join(dir, 'Tests.al'), 'codeunit 50001 T\n{\n    Subtype = Test;\n\n    [Test]\n    procedure A()\n    begin\n    end;\n}\n');
    const res = await client.send({ command: 'runtests', sourcePaths: [dir] });
    assert.strictEqual(res.exitCode, 3, JSON.stringify(res));
    const [entry] = res.compilationErrors;
    // Absolute with absoluteCompilationErrorFiles (#10251), else relative to the folder the runner runs in (tmpRoot here).
    assert.strictEqual(path.resolve(tmpRoot, entry.file), path.join(dir, 'Scratch.al'));
    assert.strictEqual(path.isAbsolute(entry.file), caps.has('absoluteCompilationErrorFiles'), entry.file);
    if (path.isAbsolute(entry.file)) {
      assert.ok(!entry.file.includes('\\'), entry.file);
      assert.ok(entry.errors[0].startsWith(entry.file), entry.errors[0]);
    }
    assert.match(entry.errors[0], /Scratch\.al\(5,\d+\): error( \w+)?: \S/);
  });

  // #10252: errors of an app with no test codeunit.
  test('an app that does not compile and has no test codeunit: exit 3 and `compilationErrors` with compileErrorsBeforeNoTest, else exit 6', async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'broken-notest-'));
    writeScratchApp(dir, '82220000-0000-0000-0000-00000000000d');
    fs.writeFileSync(path.join(dir, 'Scratch.al'), 'codeunit 50000 Scratch\n{\n    procedure Run()\n    begin\n        Missing();\n    end;\n}\n');
    const res = await client.send({ command: 'runtests', sourcePaths: [dir] });
    if (caps.has('compileErrorsBeforeNoTest')) {
      assert.strictEqual(res.exitCode, 3, JSON.stringify(res));
      assert.match(res.compilationErrors[0].errors[0], /Scratch\.al\(5,\d+\): error AL0118: /);
      assert.ok(res.warnings.some((w: string) => /do not compile/.test(w)), JSON.stringify(res.warnings));
    } else {
      assert.strictEqual(res.exitCode, 6, JSON.stringify(res));
      assert.strictEqual(res.compilationErrors, undefined);
      assert.deepStrictEqual(res.warnings, ['no test codeunit (Subtype = Test) in the given apps']);
    }
  });

  // #10250: what ALchemist shows as Problems of a scratch file.
  test('`execute` with code that does not compile: `compilationErrors` on Inline.al, at the position in the code sent', async function () {
    needs(this, 'executeCompilationErrors');
    const res = await client.send({ command: 'execute', code: BROKEN_INLINE });
    assert.strictEqual(res.exitCode, 3, JSON.stringify(res));
    assert.deepStrictEqual(res.tests, []);
    assert.match(res.compilationErrors[0].file, /al-runner-execute-[^/]+\/Inline\.al$/);
    assert.match(res.compilationErrors[0].errors[0], /Inline\.al\(7,23\): error: \S/);
  });

  test('`execute` with code that calls a missing name: a compiler error with its code', async function () {
    needs(this, 'executeCompilationErrors');
    const res = await client.send({ command: 'execute', code: 'codeunit 50000 Scratch\n{\n    trigger OnRun()\n    begin\n        Foo();\n    end;\n}\n' });
    assert.strictEqual(res.exitCode, 3, JSON.stringify(res));
    assert.match(res.compilationErrors[0].errors[0], /error AL0118: /);
  });

  test('`execute` with sourcePaths of an app that does not compile names the app\'s file, absolute', async function () {
    needs(this, 'executeCompilationErrors');
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'broken-exec-'));
    writeScratchApp(dir, '82220000-0000-0000-0000-00000000000e');
    fs.writeFileSync(path.join(dir, 'Scratch.al'), 'codeunit 50000 Scratch\n{\n    trigger OnRun()\n    begin\n        Message(;\n    end;\n}\n');
    const res = await client.send({ command: 'execute', sourcePaths: [dir] });
    assert.strictEqual(res.exitCode, 3, JSON.stringify(res));
    const entry = res.compilationErrors.find((e: any) => /Scratch\.al$/.test(e.file));
    assert.ok(entry, JSON.stringify(res.compilationErrors));
    assert.ok(path.isAbsolute(entry.file), entry.file);
    assert.strictEqual(path.resolve(entry.file), path.join(dir, 'Scratch.al'));
  });

  // #10244: the status bar says Compiling exactly while the runner compiles.
  test('`announcePhases`: phase lines before the first test line; a kept compile has no compile line', async function () {
    needs(this, 'announcePhases');
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'phases-'));
    writeScratchApp(dir, '82220000-0000-0000-0000-00000000000f');
    fs.writeFileSync(path.join(dir, 'Tests.al'), 'codeunit 50001 T\n{\n    Subtype = Test;\n\n    [Test]\n    procedure A()\n    begin\n    end;\n}\n');
    const names = ['setup', 'compile', 'engine', 'baseline', 'tests', 'coverage'];
    const phasesOf = (lines: any[]) => {
      const firstTest = lines.findIndex(l => l.type === 'test');
      assert.ok(firstTest > 0, JSON.stringify(lines));
      const before = lines.slice(0, firstTest).map(l => l.phase);
      assert.ok(lines.slice(0, firstTest).every(l => l.type === 'phase'), JSON.stringify(lines));
      for (const l of lines.filter(x => x.type === 'phase')) { assert.ok(names.includes(l.phase), l.phase); }
      return before;
    };
    const request = { command: 'runtests', sourcePaths: [dir], announcePhases: true };
    assert.deepStrictEqual(phasesOf(await client.sendStream(request)), ['setup', 'compile', 'engine', 'tests']);
    assert.ok(!phasesOf(await client.sendStream(request)).includes('compile'));
  });

  test('a runner without `announcePhases` refuses the field', async function () {
    lacks(this, 'announcePhases');
    const lines = await client.sendStream({ command: 'runtests', sourcePaths: [PROBE_APP_DIR], announcePhases: true });
    assert.match(lines[0].error, /unknown field `announcePhases` for runTests/, JSON.stringify(lines));
  });

  // #10245: the Test Explorer tree from the runner.
  test('`listTests` lists the tests of an app in source order, by procedure line and absolute file', async function () {
    needs(this, 'listTests');
    const res = await client.send({ command: 'listTests', sourcePaths: [PROBE_APP_DIR] });
    assert.strictEqual(res.type, 'tests', JSON.stringify(res));
    assert.deepStrictEqual(res.tests.map((t: any) => t.method), ['RunsLoop', 'Fails', 'Messages', 'UnhandledMessage']);
    const source = fs.readFileSync(path.join(PROBE_APP_DIR, 'src', 'Tests.al'), 'utf8').split(/\r?\n/);
    for (const t of res.tests) {
      assert.strictEqual(t.name, `Codeunit${t.codeunit}.${t.method}`);
      assert.ok(path.isAbsolute(t.file) && !t.file.includes('\\') && t.file.endsWith('v3-probe/src/Tests.al'), t.file);
      assert.match(source[t.line - 1], new RegExp(`procedure ${t.method}\\b`), JSON.stringify(t));
    }
  });

  test('`listTests` finds a `[Test]` with a comment on its line, in an app that does not compile', async function () {
    needs(this, 'listTests');
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'list-'));
    writeScratchApp(dir, '82220000-0000-0000-0000-000000000011');
    fs.writeFileSync(path.join(dir, 'Tests.al'),
      'codeunit 50001 T\n{\n    Subtype = Test;\n\n    [Test] // note\n    procedure OnSameLine()\n    begin\n        Missing();\n    end;\n}\n');
    const res = await client.send({ command: 'listTests', sourcePaths: [dir] });
    assert.deepStrictEqual(res.tests.map((t: any) => [t.name, t.line]), [['Codeunit50001.OnSameLine', 6]], JSON.stringify(res));
  });

  test('`listTests` on an app with no test codeunit answers no tests; an unknown field is refused', async function () {
    needs(this, 'listTests');
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'list-none-'));
    writeScratchApp(dir, '82220000-0000-0000-0000-000000000012');
    fs.writeFileSync(path.join(dir, 'Calc.al'), 'codeunit 50002 Calc\n{\n}\n');
    assert.deepStrictEqual(await client.send({ command: 'listTests', sourcePaths: [dir] }), { tests: [], type: 'tests' });
    const extra = await client.send({ command: 'listTests', sourcePaths: [dir], bogus: 1 });
    assert.match(extra.error, /unknown field `bogus` for listTests/, JSON.stringify(extra));
  });

  test('a runner without `listTests` does not know the command', async function () {
    lacks(this, 'listTests');
    const res = await client.send({ command: 'listTests', sourcePaths: [PROBE_APP_DIR] });
    assert.match(res.error, /^unknown command `listtests`/, JSON.stringify(res));
  });

  // TDD mode: what ALchemist lists under a test in Test Results.
  test('`tdd`: a call to a procedure that does not exist runs against a stub, and the test line names it', async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'tdd-'));
    writeScratchApp(dir, '82220000-0000-0000-0000-00000000000c');
    fs.writeFileSync(path.join(dir, 'Calc.al'), 'codeunit 50002 Calc\n{\n}\n');
    fs.writeFileSync(path.join(dir, 'Tests.al'),
      'codeunit 50001 T\n{\n    Subtype = Test;\n\n    [Test]\n    procedure Multiplies()\n    var\n        Calc: Codeunit Calc;\n    begin\n' +
      "        if Calc.Multiply(2, 3) <> 6 then Error('bad');\n    end;\n}\n");
    const plain = await client.sendStream({ command: 'runtests', sourcePaths: [dir] });
    assert.match(JSON.stringify(plain[plain.length - 1].compilationErrors), /Multiply/, 'without `tdd` the call does not compile');
    const lines = await client.sendStream({ command: 'runtests', sourcePaths: [dir], tdd: true, coverage: true, perTestCoverage: true });
    const [line] = lines.filter(l => l.type === 'test');
    // Per-test coverage: keyed by the name of the test line, with the file spelled as in `coverage`.
    const summary = lines[lines.length - 1];
    assert.deepStrictEqual(summary.perTestCoverage.map((t: any) => t.test), [line.name]);
    const ran = summary.perTestCoverage[0].coverage.map((c: any) => c.file);
    assert.ok(ran.length > 0 && ran.every((f: string) => summary.coverage.some((c: any) => c.file === f)), JSON.stringify(ran));
    assert.strictEqual(line?.status, 'fail', JSON.stringify(lines));
    assert.strictEqual(line.stubbed, true);
    assert.deepStrictEqual(line.generatedStubs, ['Calc: procedure "Multiply"(Arg1: Integer, Arg2: Integer): Integer']);
  });

  // The settings alchemist.stopAfterFirstFailure and alchemist.testTimeoutSecs.
  test('`stopAfterFirstFailure` and `testTimeoutSecs` are fields of runtests: the answer is a summary', async () => {
    const lines = await client.sendStream({ command: 'runtests', sourcePaths: [PROBE_APP_DIR], stopAfterFirstFailure: true, testTimeoutSecs: 60 });
    const last = lines[lines.length - 1];
    assert.strictEqual(last.type, 'summary', JSON.stringify(last));
    assert.strictEqual(last.error, undefined, JSON.stringify(last));
  });

  // Profile Tests: one file per app run, and how a record operation sits under its routine.
  // One test only: ALchemist sends no `testIsolation`, so tests that share keys collide.
  const PROFILE_LIB =
    'codeunit 50401 Lib\n{\n    procedure Mixed()\n    var\n        r: Record "Prof Item";\n    begin\n' +
    '        r.Id := 1;\n        r.Insert();\n        r.Id := 2;\n        r.Insert();\n        r.Get(1);\n        r.Get(2);\n        r.Get(1);\n    end;\n}\n';
  /** 0-based line of `r.Id := 1;`, the first statement of Mixed. */
  const MIXED_FIRST_LINE = 6;
  let profiled: Promise<{ summary: any; sent: string; profile: any; libFile: string }> | undefined;
  /** One profile run of the app, shared by the tests below. */
  const profileRun = () => profiled ??= (async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'profile-'));
    fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({
      id: '82220000-0000-0000-0000-0000000000e6', name: 'Profile Contract', publisher: 'ALchemist', version: '1.0.0.0',
      idRanges: [{ from: 50400, to: 50449 }], runtime: '12.0', dependencies: [],
    }));
    fs.writeFileSync(path.join(dir, 'Item.al'),
      'table 50400 "Prof Item"\n{\n    fields\n    {\n        field(1; Id; Integer) { }\n    }\n    keys { key(PK; Id) { Clustered = true; } }\n}\n');
    const libFile = path.join(dir, 'Lib.al');
    fs.writeFileSync(libFile, PROFILE_LIB);
    fs.writeFileSync(path.join(dir, 'Tests.al'),
      'codeunit 50402 "Prof Tests"\n{\n    Subtype = Test;\n\n    [Test]\n    procedure RunsMixed()\n    var\n        l: Codeunit Lib;\n    begin\n        l.Mixed();\n    end;\n}\n');
    // Native separators: ALchemist sends path.join's output.
    const sent = path.join(tmpRoot, 'p.alcpuprofile');
    const lines = await client.sendStream({ command: 'runtests', sourcePaths: [dir], captureValues: false, profile: { path: sent, mode: 'instrumentation' } });
    const summary = lines[lines.length - 1];
    assert.strictEqual(summary.passed, 1, JSON.stringify(lines));
    const files = summary.profile?.files;
    const profile = Array.isArray(files) && typeof files[0] === 'string' && fs.existsSync(files[0])
      ? JSON.parse(fs.readFileSync(files[0], 'utf8')) : undefined;
    return { summary, sent, profile, libFile };
  })();

  /** The record-operation nodes: synthetic, under a synthetic node, and that node's parent. */
  function operationNodes(profile: any) {
    const byId = new Map<number, any>(profile.nodes.map((n: any) => [n.id, n]));
    const parent = new Map<number, any>();
    for (const n of profile.nodes) { for (const c of n.children ?? []) { parent.set(c, n); } }
    return profile.nodes
      .filter((n: any) => n.isSynthetic === true && parent.get(n.id)?.isSynthetic === true)
      .map((n: any) => ({ node: byId.get(n.id), routine: parent.get(parent.get(n.id).id) }));
  }

  test('`profile` with a path ending in .alcpuprofile writes one file and names it in the summary', async () => {
    const { summary, sent, profile } = await profileRun();
    const files = summary.profile?.files;
    assert.ok(Array.isArray(files) && files.length === 1 && typeof files[0] === 'string', JSON.stringify(summary.profile));
    assert.strictEqual(path.resolve(files[0]), path.resolve(sent));
    assert.ok(profile, `${files[0]} exists and parses`);
    assert.strictEqual(profile.alRunner?.mode, 'instrumentation');
    assert.ok(Array.isArray(profile.nodes));
  });

  test('a record operation is a synthetic node under a synthetic node under its routine', async () => {
    const { profile, libFile } = await profileRun();
    const ops = operationNodes(profile);
    assert.deepStrictEqual(ops.map((o: any) => [o.node.callFrame.functionName, o.node.hitCount]).sort(),
      [['Get "Prof Item"', 3], ['Insert "Prof Item"', 2]], JSON.stringify(ops.map((o: any) => o.node)));
    for (const { routine } of ops) {
      assert.match(routine.callFrame.url, /^file:/);
      const file = decodeURIComponent(new URL(routine.callFrame.url).pathname).replace(/^\/\/\?\//, '').replace(/^\/(?=[A-Za-z]:)/, '');
      assert.strictEqual(path.resolve(file).toLowerCase(), path.resolve(libFile).toLowerCase(), routine.callFrame.url);
      assert.strictEqual(routine.callFrame.lineNumber, MIXED_FIRST_LINE);
      // The hover answers on these: the 0-based lines of the routine that ran.
      const lines = [...new Set((routine.positionTicks ?? []).map((t: any) => t.line))].sort((a: any, b: any) => a - b);
      assert.deepStrictEqual(lines, [6, 7, 8, 9, 10, 11, 12], JSON.stringify(routine.positionTicks));
    }
  });

  // The limit the hover states. Meant to fail the day the runner sends each operation's own line: then use it.
  test('record operations carry the line of their routine, not their own (the limit the hover states)', async () => {
    const { profile } = await profileRun();
    const ops = operationNodes(profile);
    assert.strictEqual(ops.length, 2);
    for (const { node } of ops) {
      assert.strictEqual(node.callFrame.lineNumber, MIXED_FIRST_LINE);
      assert.strictEqual(node.callFrame.url, '');
    }
  });

  test('`profile` without `path` is refused', async () => {
    const lines = await client.sendStream({ command: 'runtests', sourcePaths: [PROBE_APP_DIR], profile: { mode: 'instrumentation' } });
    const res = lines[lines.length - 1];
    assert.strictEqual(typeof res.error, 'string', JSON.stringify(res));
    assert.ok(res.error.includes('path'), res.error);
  });

  // Without the errors ALchemist only says "does not compile" (#10250).
  test('`execute` with code that does not compile, runner without `executeCompilationErrors`: exit 3 and no `compilationErrors`', async function () {
    lacks(this, 'executeCompilationErrors');
    const res = await client.send({ command: 'execute', code: 'codeunit 50000 Scratch\n{\n    trigger OnRun()\n    begin\n        Message(;\n    end;\n}\n' });
    assert.strictEqual(res.exitCode, 3, JSON.stringify(res));
    assert.strictEqual(res.compilationErrors, undefined);
  });

  // How ALchemist runs a scratch file against an app (#9987). A bare statement list here runs nothing yet (#10210).
  test('`code` with `sourcePaths`: the inline codeunit calls into the app, and its positions are in Inline.al', async () => {
    const res = await client.send({
      command: 'execute',
      code: 'codeunit 50001 CtxScratch\n{\n    trigger OnRun()\n    var\n        cu: Codeunit ParityCU;\n        n: Integer;\n    begin\n' +
        "        n := cu.DoLoop();\n        Message('n=%1', n);\n    end;\n}\n",
      sourcePaths: [PARITY_APP_DIR],
      captureValues: true,
      iterationTracking: true,
      coverage: true,
    });
    assert.strictEqual(res.exitCode, 0, JSON.stringify(res));
    assert.deepStrictEqual(res.messages.map((m: any) => [m.text, m.line]), [['n=15', 9]]);
    assert.match(res.messages[0].file, /al-runner-execute-[^/]+\/Inline\.al$/);
    const n = res.tests[0].capturedValues.find((cv: any) => cv.variableName === 'n');
    assert.strictEqual(n.line, 8);
    assert.match(n.file, /al-runner-execute-[^/]+\/Inline\.al$/);
  });

  // Run Again with Same Seed: the summary names the seed, and a request with it draws the same values.
  test('`seed`: the summary names the seed of a run, and two runs with that seed capture the same Random and Guid', async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'seed-'));
    fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({
      id: '82220000-0000-0000-0000-0000000000e7', name: 'Seed Contract', publisher: 'ALchemist', version: '1.0.0.0',
      idRanges: [{ from: 50450, to: 50459 }], runtime: '12.0', dependencies: [],
    }));
    fs.writeFileSync(path.join(dir, 'Tests.al'),
      'codeunit 50450 "Seed Tests"\n{\n    Subtype = Test;\n\n    [Test]\n    procedure Draws()\n    var\n        n: Integer;\n        g: Guid;\n    begin\n' +
      '        n := Random(1000000);\n        g := CreateGuid();\n    end;\n}\n');
    /** One run: the summary's seed fields and the values of `n` and `g`. */
    const run = async (seed?: number) => {
      const lines = await client.sendStream({ command: 'runtests', sourcePaths: [dir], captureValues: true, ...(seed !== undefined && { seed }) });
      const summary = lines[lines.length - 1];
      assert.strictEqual(summary.passed, 1, JSON.stringify(lines));
      const captured = lines.find(l => l.type === 'test').capturedValues ?? [];
      const value = (name: string) => captured.find((cv: any) => cv.variableName === name)?.value;
      return { seed: summary.seed, seedSource: summary.seedSource, n: value('n'), g: value('g') };
    };
    const first = await run();
    assert.ok(Number.isInteger(first.seed), JSON.stringify(first));
    assert.strictEqual(typeof first.seedSource, 'string', JSON.stringify(first));
    const again = await run(first.seed);
    assert.strictEqual(again.seed, first.seed);
    assert.notStrictEqual(first.n, undefined, JSON.stringify(first));
    assert.notStrictEqual(first.g, undefined, JSON.stringify(first));
    assert.deepStrictEqual([again.n, again.g], [first.n, first.g]);
    // Another seed is another draw, so the equality above is the seed's doing.
    const other = await run(first.seed === 7 ? 8 : 7);
    assert.strictEqual(other.seed, first.seed === 7 ? 8 : 7);
    assert.notDeepStrictEqual([other.n, other.g], [first.n, first.g]);
  });
});
