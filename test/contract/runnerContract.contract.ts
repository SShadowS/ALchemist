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

  /** Send `runTests`; returns every line up to and including the summary (or an error line). */
  async sendStream(payload: object, timeoutMs = 60_000): Promise<any[]> {
    this.proc.stdin.write(JSON.stringify(payload) + '\n');
    const lines: any[] = [];
    for (;;) {
      const obj = JSON.parse(await this.nextLine(timeoutMs));
      lines.push(obj);
      if (obj.type === 'summary' || obj.error) return lines;
    }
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
  });

  suiteTeardown(async function () {
    this.timeout(10_000);
    if (client) { await client.shutdown(); }
    if (tmpRoot) { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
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
    assert.match(failed.stackFrames[0], /^"ProbeLib"\(CodeUnit 50300\)\.Boom line 2 /);
  });

  test('runSelectedOnly with the complement excluded runs one test', async () => {
    const lines = await client.sendStream({
      command: 'runtests', sourcePaths: [PROBE_APP_DIR], runSelectedOnly: true,
      excludeTestsExact: ['Codeunit50301.RunsLoop', 'Codeunit50301.Fails', 'Codeunit50301.UnhandledMessage'],
    });
    assert.deepStrictEqual(lines.filter(l => l.type === 'test').map(l => l.method), ['Messages']);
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
    // Without a test codeunit the answer is exit 6, "no test codeunit", and the errors are not reported (#10252).
    fs.writeFileSync(path.join(dir, 'Tests.al'), 'codeunit 50001 T\n{\n    Subtype = Test;\n\n    [Test]\n    procedure A()\n    begin\n    end;\n}\n');
    const res = await client.send({ command: 'runtests', sourcePaths: [dir] });
    assert.strictEqual(res.exitCode, 3, JSON.stringify(res));
    const [entry] = res.compilationErrors;
    // Relative to the folder the runner runs in (tmpRoot here), absolute when the app is on another drive.
    assert.strictEqual(path.resolve(tmpRoot, entry.file), path.join(dir, 'Scratch.al'));
    assert.match(entry.errors[0], /Scratch\.al\(5,\d+\): error( \w+)?: \S/);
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

  // ALchemist says "does not compile" with no position until `execute` sends them too (#10250).
  test('`execute` with code that does not compile: exit 3 and no `compilationErrors`', async () => {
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
});
