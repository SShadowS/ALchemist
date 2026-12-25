import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import type { TestHooks } from '../../src/extension';
import { resolveReleasedRunner, pinRunnerViaEnv } from '../helpers/releasedRunner';

/**
 * The wiring of `activate()` in a real VS Code with a real runner: what the unit suites cannot reach.
 * runSmokeTests.ts opens the generated folder `ALCHEMIST_WIRING_WS` as the workspace.
 */
const WS = process.env.ALCHEMIST_WIRING_WS ?? '';

const BROKEN = 'codeunit 50000 Broken\n{\n    procedure Run()\n    begin\n        Message(;\n    end;\n}\n';
const FIXED = BROKEN.replace('Message(;', "Message('ok');");
const TESTS = 'codeunit 50001 T\n{\n    Subtype = Test;\n\n    [Test]\n    procedure A()\n    begin\n    end;\n}\n';

const SCRATCH_OK = `codeunit 50000 Scratch
{
    trigger OnRun()
    var
        total: Integer;
    begin
        total := 40 + 2;
    end;
}
`;
const SCRATCH_BROKEN = SCRATCH_OK.replace('total := 40 + 2;', 'total := 40 + ;');

// TDD mode: the test calls a procedure Calc does not declare.
const TDD_CALC = 'codeunit 50100 Calc\n{\n}\n';
const TDD_TESTS = `codeunit 50101 TddTests
{
    Subtype = Test;

    [Test]
    procedure Multiplies()
    var
        Calc: Codeunit Calc;
    begin
        if Calc.Multiply(2, 3) <> 6 then Error('bad');
    end;
}
`;

// Per-test coverage: each test runs one procedure; the exit lines are 4 and 9 (0-based).
const COV_MATH = `codeunit 50200 Math
{
    procedure Add(a: Integer; b: Integer): Integer
    begin
        exit(a + b);
    end;

    procedure Sub(a: Integer; b: Integer): Integer
    begin
        exit(a - b);
    end;
}
`;
const COV_TESTS = `codeunit 50201 MathTests
{
    Subtype = Test;

    [Test]
    procedure TestAdd()
    var
        M: Codeunit Math;
    begin
        if M.Add(2, 3) <> 5 then Error('add');
    end;

    [Test]
    procedure TestSub()
    var
        M: Codeunit Math;
    begin
        if M.Sub(5, 3) <> 2 then Error('sub');
    end;
}
`;

// #9985: the test fails inside Lib.Boom, at its Error on line 5 (1-based), column 9.
const FRAMES_LIB = `codeunit 50300 FramesLib
{
    procedure Boom()
    begin
        Error('boom');
    end;
}
`;
const FRAMES_TESTS = `codeunit 50301 FramesTests
{
    Subtype = Test;

    [Test]
    procedure Fails()
    var
        L: Codeunit FramesLib;
    begin
        L.Boom();
    end;
}
`;

// #10245: the file scan misses a `[Test]` that shares its line; the runner's list has it.
const LISTED_TESTS = `codeunit 50401 ListedTests
{
    Subtype = Test;

    [Test]
    procedure Ordinary()
    begin
    end;

    [Test] // same line
    procedure OnSameLine()
    begin
    end;
}
`;

// Profile Tests: one test, so no two tests share a key (ALchemist sends no `testIsolation`).
const PROFILE_TABLE = `table 50500 "Prof Row"
{
    fields
    {
        field(1; Id; Integer) { }
    }
    keys { key(PK; Id) { Clustered = true; } }
}
`;
// The first statement of InsertThree, the `for`, is on line 8 (1-based).
const PROFILE_LIB = `codeunit 50501 ProfLib
{
    procedure InsertThree()
    var
        r: Record "Prof Row";
        i: Integer;
    begin
        for i := 1 to 3 do begin
            r.Id := i;
            r.Insert();
        end;
    end;
}
`;
const PROFILE_TESTS = `codeunit 50502 ProfTests
{
    Subtype = Test;

    [Test]
    procedure InsertsThree()
    var
        L: Codeunit ProfLib;
    begin
        L.InsertThree();
    end;
}
`;

/** One app in its own folder of the workspace: the model stops at the first app.json, so none sits at the root. */
function writeApp(folder: string, id: string, files: Record<string, string>): string {
  const dir = path.join(WS, folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({
    id, name: folder, publisher: 'Probe', version: '1.0.0.0', dependencies: [],
  }));
  for (const [name, text] of Object.entries(files)) { fs.writeFileSync(path.join(dir, name), text); }
  return dir;
}

/** Waits until `probe` returns a value. A first run compiles, so the wait is long. */
async function until<T>(what: string, probe: () => T | undefined | false, ms = 45_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = probe();
    if (value) { return value; }
    if (Date.now() > end) { throw new Error(`timed out waiting for ${what}`); }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

suite('Wiring: activate() in a real VS Code', function () {
  this.timeout(120_000);

  const vscode = require('vscode');
  let hooks: TestHooks;
  const statusText = (): string => hooks.getStatusBar().text;
  let brokenDir: string, tddDir: string, covDir: string, noTestDir: string, framesDir: string, listedDir: string, profileDir: string;
  const runnerProblems = () => vscode.languages.getDiagnostics()
    .flatMap(([uri, ds]: [any, any[]]) => ds.filter(d => d.source === 'AL Runner').map(d => `${uri.fsPath}: ${d.message}`));

  suiteSetup(async () => {
    assert.ok(WS, 'ALCHEMIST_WIRING_WS must name the workspace folder (runSmokeTests.ts)');
    brokenDir = writeApp('broken', '82220000-0000-0000-0000-0000000000e1', { 'Broken.al': BROKEN, 'Tests.al': TESTS });
    tddDir = writeApp('tdd', '82220000-0000-0000-0000-0000000000e2', { 'Calc.al': TDD_CALC, 'Tests.al': TDD_TESTS });
    covDir = writeApp('cov', '82220000-0000-0000-0000-0000000000e3', { 'Math.al': COV_MATH, 'Tests.al': COV_TESTS });
    noTestDir = writeApp('notest', '82220000-0000-0000-0000-0000000000e4', { 'Broken.al': BROKEN });
    framesDir = writeApp('frames', '82220000-0000-0000-0000-0000000000e5', { 'Lib.al': FRAMES_LIB, 'Tests.al': FRAMES_TESTS });
    listedDir = writeApp('listed', '82220000-0000-0000-0000-0000000000e6', { 'Tests.al': LISTED_TESTS });
    profileDir = writeApp('profile', '82220000-0000-0000-0000-0000000000e7', { 'Row.al': PROFILE_TABLE, 'Lib.al': PROFILE_LIB, 'Tests.al': PROFILE_TESTS });

    pinRunnerViaEnv(resolveReleasedRunner(), vscode.workspace.getConfiguration('alchemist').get('alRunnerPath') as string | undefined);
    const ext = vscode.extensions.getExtension('SShadowSdk.al-chemist');
    assert.ok(ext, 'ALchemist must be registered');
    hooks = (await ext.activate()) as TestHooks;
    assert.ok(hooks, 'activate() must return TestHooks');
    await hooks.awaitEngineReady();
  });

  test('a test run of an app that does not compile puts the error in Problems, and the next run removes it', async () => {
    const broken = vscode.Uri.file(path.join(brokenDir, 'Broken.al'));
    const app = hooks.getWorkspaceModel().getAppContaining(broken.fsPath);
    assert.ok(app, 'the generated app must be in the workspace model: is this window open on ALCHEMIST_WIRING_WS?');
    const ours = () => vscode.languages.getDiagnostics(broken).filter((d: any) => d.source === 'AL Runner');

    await hooks.runApp(app.id);
    const [problem] = ours();
    assert.ok(problem, `Broken.al must have a problem; status: ${statusText()}; all diagnostics: ${JSON.stringify(vscode.languages.getDiagnostics())}`);
    assert.strictEqual(problem.severity, vscode.DiagnosticSeverity.Error);
    assert.deepStrictEqual([problem.range.start.line, problem.range.start.character], [4, 16], 'at `;` of `Message(;`');

    fs.writeFileSync(broken.fsPath, FIXED);
    await hooks.runApp(app.id);
    assert.deepStrictEqual(ours(), [], 'the run that compiles clears the problem');
    assert.strictEqual(statusText(), '$(check) 1/1');
  });

  test('a test file written outside the editor gets its item, and loses it when the file is deleted', async () => {
    const file = path.join(brokenDir, 'Pulled.al');
    const id = 'test-82220000-0000-0000-0000-0000000000e1-50002-Pulled';
    const has = () => hooks.getTestController().getTestItemsById().has(id);
    assert.strictEqual(has(), false);

    // VS Code starts watching the folder a moment after the window opens, and a write before that gives no event.
    const probe = path.join(WS, 'probe.txt');
    const watcher = vscode.workspace.createFileSystemWatcher('**/probe.txt');
    let live = false;
    watcher.onDidCreate(() => { live = true; });
    watcher.onDidChange(() => { live = true; });
    try {
      await until('VS Code to watch the workspace folder', () => { fs.writeFileSync(probe, String(Date.now())); return live; });
    } finally {
      watcher.dispose();
    }

    fs.writeFileSync(file, TESTS.replace('50001 T', '50002 P').replace('procedure A', 'procedure Pulled'));
    await until('the item of the new file', has);

    fs.rmSync(file);
    await until('the item to go', () => !has());
  });

  test('a scratch file runs as it is typed, unsaved, and code that does not compile keeps the values', async () => {
    await vscode.commands.executeCommand('alchemist.newScratchFile');
    const editor = vscode.window.activeTextEditor;
    assert.strictEqual(editor.document.languageId, 'al', 'the al-language stub must be loaded');
    const file = editor.document.uri.fsPath;
    const whole = () => new vscode.Range(0, 0, editor.document.lineCount, 0);
    const totals = () => (hooks.getDecorationManager().getValueSource(file)?.captures ?? [])
      .filter(c => c.variableName.toLowerCase() === 'total').map(c => c.value);

    await editor.edit((b: any) => b.replace(whole(), SCRATCH_OK));
    await until('the value of the typed run', () => totals().includes('42'));
    assert.strictEqual(editor.document.isDirty, true, 'the run took the buffer: nothing was saved');
    assert.ok(statusText().startsWith('$(check) Scratch '), statusText());

    await editor.edit((b: any) => b.replace(whole(), SCRATCH_BROKEN));
    await until('the status of the typed run that does not compile', () => statusText() === '$(edit) Scratch does not compile yet');
    assert.ok(totals().includes('42'), 'the last values stay');

    // #10250: the scratch file's errors in Problems, on a runner that sends them for `execute`.
    const ours = () => vscode.languages.getDiagnostics(editor.document.uri).filter((d: any) => d.source === 'AL Runner');
    if ((await hooks.capabilities()).has('executeCompilationErrors')) {
      const problems = ours();
      assert.strictEqual(problems.length, 1, JSON.stringify(problems));
      assert.strictEqual(problems[0].severity, vscode.DiagnosticSeverity.Error);
      assert.deepStrictEqual([problems[0].range.start.line, problems[0].range.start.character], [6, 22], 'at `;` of `40 + ;`');
      await editor.edit((b: any) => b.replace(whole(), SCRATCH_OK));
      await until('the typed run that compiles to remove the problem', () => ours().length === 0);
    } else {
      assert.deepStrictEqual(ours(), []);
    }

    // The revert is an edit too, but a file no editor shows is not run: that run would replace a test run.
    await editor.edit((b: any) => b.replace(whole(), SCRATCH_BROKEN));
    await until('the typed run that does not compile', () => statusText() === '$(edit) Scratch does not compile yet');
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    await new Promise(resolve => setTimeout(resolve, 800));
    assert.strictEqual(statusText(), '$(edit) Scratch does not compile yet', 'the reverted, closed file did not run');
  });

  test('a test run of an app with no test codeunit that does not compile: Problems on a runner with compileErrorsBeforeNoTest', async () => {
    const broken = vscode.Uri.file(path.join(noTestDir, 'Broken.al'));
    const app = hooks.getWorkspaceModel().getAppContaining(broken.fsPath);
    assert.ok(app, 'the app with no test codeunit must be in the workspace model');
    const ours = () => vscode.languages.getDiagnostics(broken).filter((d: any) => d.source === 'AL Runner');

    await hooks.runApp(app.id);
    if ((await hooks.capabilities()).has('compileErrorsBeforeNoTest')) {
      const [problem] = ours();
      assert.ok(problem, `Broken.al must have a problem; status: ${statusText()}`);
      assert.deepStrictEqual([problem.range.start.line, problem.range.start.character], [4, 16], 'at `;` of `Message(;`');
    } else {
      assert.deepStrictEqual(ours(), []);
    }
  });

  test('TDD mode: a test that calls a procedure that does not exist runs against a stub', async () => {
    const app = hooks.getWorkspaceModel().getAppContaining(vscode.Uri.file(path.join(tddDir, 'Tests.al')).fsPath);
    assert.ok(app, 'the TDD app must be in the workspace model');
    const config = () => vscode.workspace.getConfiguration('alchemist');

    await hooks.runApp(app.id);
    assert.strictEqual(statusText(), '$(error) Run failed', 'without TDD mode the call does not compile');
    assert.ok(runnerProblems().some((p: string) => /Multiply/.test(p)), JSON.stringify(runnerProblems()));

    try {
      await config().update('tddMode', true, vscode.ConfigurationTarget.Workspace);
      assert.strictEqual(config().get('tddMode'), true);
      await hooks.runApp(app.id);
      assert.deepStrictEqual(runnerProblems(), [], 'the run with the stub compiles');
      assert.match(statusText(), /^\$\(error\) 0\/1\b/, 'one test ran, against the stub, and failed');
    } finally {
      await config().update('tddMode', undefined, vscode.ConfigurationTarget.Workspace);
    }
  });

  test('a test that fails inside a library is marked at the failing line on a runner with testLineFrames', async () => {
    // fsPath: the model keeps the drive letter as VS Code spells it.
    const lib = vscode.Uri.file(path.join(framesDir, 'Lib.al')).fsPath;
    const app = hooks.getWorkspaceModel().getAppContaining(lib);
    assert.ok(app, 'the frames app must be in the workspace model');
    await hooks.runApp(app.id);
    const bucket = hooks.getDecorationManager().getBuckets().find(b => b.label === 'Fails' && b.appPath === app.path);
    assert.ok(bucket, `the failing test must have a value bucket; status: ${statusText()}`);
    assert.strictEqual(bucket.failed, true);
    if ((await hooks.capabilities()).has('testLineFrames')) {
      assert.ok(bucket.failure, 'the failure position');
      assert.strictEqual(path.resolve(bucket.failure.file).toLowerCase(), path.resolve(lib).toLowerCase());
      assert.deepStrictEqual([bucket.failure.line, bucket.failure.column], [5, 9]);
    } else {
      assert.strictEqual(bucket.failure, undefined);
    }
  });

  test('a `[Test]` sharing its line is in the Test Explorer and runs, on a runner with listTests', async () => {
    const app = hooks.getWorkspaceModel().getAppContaining(vscode.Uri.file(path.join(listedDir, 'Tests.al')).fsPath);
    assert.ok(app, 'the listed app must be in the workspace model');
    const onSameLine = () => [...hooks.getTestController().getTestItemsById().values()]
      .find(i => i.label === 'OnSameLine' && i.id.includes(app.id));
    if ((await hooks.capabilities()).has('listTests')) {
      await until('the item the runner lists', onSameLine);
      await hooks.runApp(app.id);
      assert.strictEqual(statusText(), '$(check) 2/2');
    } else {
      assert.strictEqual(onSameLine(), undefined);
    }
  });

  test('per-test coverage: each file names the tests that ran it, and a test\'s details are only its statements', async () => {
    const app = hooks.getWorkspaceModel().getAppContaining(vscode.Uri.file(path.join(covDir, 'Tests.al')).fsPath);
    assert.ok(app, 'the coverage app must be in the workspace model');
    await hooks.runApp(app.id);
    assert.strictEqual(statusText(), '$(check) 2/2');

    const controller = hooks.getTestController();
    const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
    const math = controller.lastCoverage.find(fc => same(fc.uri.fsPath, path.join(covDir, 'Math.al')));
    assert.ok(math, `Math.al must have coverage: ${controller.lastCoverage.map(fc => fc.uri.fsPath).join(', ')}`);
    assert.deepStrictEqual((math.includesTests ?? []).map(i => i.label).sort(), ['TestAdd', 'TestSub']);

    const item = (label: string) => [...controller.getTestItemsById().values()].find(i => i.label === label)!;
    const linesOf = async (label: string) =>
      ((await controller.runProfile.loadDetailedCoverageForTest!(undefined as any, math, item(label), undefined as any)) as any[])
        .map(d => d.location.start.line);
    assert.deepStrictEqual(await linesOf('TestAdd'), [4], 'TestAdd ran only the exit of Add');
    assert.deepStrictEqual(await linesOf('TestSub'), [9], 'TestSub ran only the exit of Sub');
  });

  test('a profile run writes one .alcpuprofile and opens it', async () => {
    const app = hooks.getWorkspaceModel().getAppContaining(vscode.Uri.file(path.join(profileDir, 'Tests.al')).fsPath);
    assert.ok(app, 'the profile app must be in the workspace model');
    await hooks.profileApp(app.id);
    assert.strictEqual(statusText(), '$(check) 1/1');
    const profileTabs = () => vscode.window.tabGroups.all.flatMap((g: any) => g.tabs)
      .filter((t: any) => typeof t.input?.uri?.path === 'string' && t.input.uri.path.endsWith('.alcpuprofile'));
    await until('the profile tab', () => profileTabs().length > 0, 10_000);
    const tabs = profileTabs();
    assert.strictEqual(tabs.length, 1, JSON.stringify(tabs.map((t: any) => t.input.uri.fsPath)));
    assert.ok(fs.existsSync(tabs[0].input.uri.fsPath), tabs[0].input.uri.fsPath);
    assert.ok(!hooks.getDecorationManager().getBuckets().some(b => b.appPath === app.path), 'a profile run paints nothing');
  });

  test('after a profile run the library routine says how many record operations it made', async () => {
    const lib = vscode.Uri.file(path.join(profileDir, 'Lib.al'));
    const app = hooks.getWorkspaceModel().getAppContaining(lib.fsPath);
    assert.ok(app, 'the profile app must be in the workspace model');
    await hooks.profileApp(app.id);
    /** 0-based line of the `for`, the first statement of InsertThree. */
    const line = 7;

    // The runner's url, normalised, must match VS Code's own path of the file.
    const routines = hooks.getProfileStore().forFile(lib.fsPath);
    assert.strictEqual(routines.length, 1, JSON.stringify(hooks.getProfileStore().routines()));
    assert.deepStrictEqual(routines[0].ops, [{ name: 'Insert "Prof Row"', count: 3 }]);
    assert.strictEqual(routines[0].line, line);

    // The lens and hover commands need the document open.
    const editor = await vscode.window.showTextDocument(lib);
    const lenses: any[] = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', lib);
    const ours = lenses.filter(l => l.command?.title?.includes('3 record operations'));
    assert.strictEqual(ours.length, 1, JSON.stringify(lenses.map(l => l.command?.title)));
    assert.strictEqual(ours[0].range.start.line, line);

    const hovers: any[] = await vscode.commands.executeCommand('vscode.executeHoverProvider', lib, new vscode.Position(line, 8));
    const text = hovers.flatMap(h => h.contents).map((c: any) => (typeof c === 'string' ? c : c.value)).join('\n');
    assert.ok(text.includes('Insert "Prof Row"'), text);

    // An edit makes the lines of that file uncertain: its routines go.
    await editor.edit((b: any) => b.insert(new vscode.Position(0, 0), '\n'));
    await until('the edited file\'s routines to go', () => hooks.getProfileStore().forFile(lib.fsPath).length === 0, 5_000);
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  });

  test('a normal run keeps the record events of a test on a runner with recordWrites, and Show Record Timeline opens its panel', async () => {
    const app = hooks.getWorkspaceModel().getAppContaining(vscode.Uri.file(path.join(profileDir, 'Tests.al')).fsPath);
    assert.ok(app, 'the profile app must be in the workspace model');
    await hooks.runApp(app.id);
    const bucket = hooks.getDecorationManager().getBuckets().find(b => b.label === 'InsertsThree' && b.appPath === app.path);
    assert.ok(bucket?.records, `the test must have a value bucket; status: ${statusText()}`);
    if ((await hooks.capabilities()).has('recordWrites')) {
      const inserts = (bucket.records.recordEvents ?? []).filter(e => e.kind === 'write' && e.operation === 'insert' && e.table.name === 'Prof Row');
      assert.strictEqual(inserts.length, 3, JSON.stringify(bucket.records.recordEvents));
    } else {
      assert.strictEqual(bucket.records.recordEvents, undefined);
    }

    await vscode.commands.executeCommand('alchemist.showRecordTimeline');
    const panelTabs = () => vscode.window.tabGroups.all.flatMap((g: any) => g.tabs)
      .filter((t: any) => typeof t.input?.viewType === 'string' && t.input.viewType.endsWith('alchemistRecordTimeline'));
    await until('the record timeline tab', () => panelTabs().length > 0, 10_000);
    assert.strictEqual(panelTabs()[0].label, 'ALchemist: Records');
  });
});
