import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  isScratchFile,
  scratchAppFor,
  ScratchManager,
  getScratchBundleDir,
  prepareScratchApp,
} from '../../src/scratch/scratchManager';
import { AlApp } from '../../src/workspace/types';

const makeApp = (overrides: Partial<AlApp> = {}): AlApp => ({
  path: '/ws/MyApp', id: 'x', name: 'MyApp', publisher: 'p',
  version: '1.0.0.0', dependencies: [], ...overrides,
});

/** A Memento over a Map: `update(key, undefined)` removes the key, as VS Code does. */
function fakeMemento() {
  const map = new Map<string, unknown>();
  return {
    map,
    keys: () => [...map.keys()],
    get: <T>(key: string, fallback?: T): T => (map.has(key) ? map.get(key) : fallback) as T,
    update: async (key: string, value: unknown) => { if (value === undefined) { map.delete(key); } else { map.set(key, value); } },
  };
}

/** Replaces members of the vscode mock and puts them back in `restore()`. */
function stubber() {
  const undo: Array<() => void> = [];
  return {
    set(target: any, key: string, value: unknown) {
      const old = target[key];
      target[key] = value;
      undo.push(() => { target[key] = old; });
    },
    restore() { while (undo.length) { undo.pop()!(); } },
  };
}

const activeEditorFor = (filePath: string, text = '') => ({ document: { uri: { fsPath: filePath }, getText: () => text } });

suite('ScratchManager', () => {
  suite('isScratchFile', () => {
    const DIR = path.resolve('/work/alchemist-scratch');

    test('a file directly in the scratch dir is a scratch file', () => {
      assert.strictEqual(isScratchFile(path.join(DIR, 'scratch1.al'), DIR), true);
    });

    test('a file in a bundle dir under the scratch dir is a scratch file', () => {
      assert.strictEqual(isScratchFile(path.join(DIR, 'scratch1', 'scratch1.al'), DIR), true);
    });

    test('a sibling folder whose name starts with the scratch dir name is not', () => {
      assert.strictEqual(isScratchFile(path.resolve('/work/alchemist-scratch-notes/src/A.al'), DIR), false);
    });

    test('a workspace path that merely contains the folder name is not', () => {
      assert.strictEqual(isScratchFile(path.resolve('/repo/alchemist-scratch/src/A.al'), DIR), false);
    });

    test('a normal project file is not', () => {
      assert.strictEqual(isScratchFile(path.resolve('/workspace/src/MyCodeunit.al'), DIR), false);
    });

    test('the scratch dir itself and its parent are not', () => {
      assert.strictEqual(isScratchFile(DIR, DIR), false);
      assert.strictEqual(isScratchFile(path.dirname(DIR), DIR), false);
    });

    test('a trailing separator on the scratch dir does not matter', () => {
      assert.strictEqual(isScratchFile(path.join(DIR, 'scratch1', 'scratch1.al'), DIR + path.sep), true);
    });

    test('drive-letter case does not matter on Windows', function () {
      if (process.platform !== 'win32') { this.skip(); }
      assert.strictEqual(
        isScratchFile('c:\\Store\\alchemist-scratch\\scratch1\\scratch1.al', 'C:\\Store\\alchemist-scratch'), true);
      assert.strictEqual(
        isScratchFile('D:\\Store\\alchemist-scratch\\scratch1\\scratch1.al', 'C:\\Store\\alchemist-scratch'), false);
    });
  });

});

suite('scratchAppFor: the app a scratch file runs against', () => {
  const a = makeApp({ id: 'a', name: 'A' });
  const b = makeApp({ id: 'b', name: 'B', path: '/ws/B' });

  test('the stored app', () => {
    assert.strictEqual(scratchAppFor([a, b], 'b'), b);
  });

  test('standalone for no id, whatever apps there are', () => {
    assert.strictEqual(scratchAppFor([a, b], undefined), undefined);
    assert.strictEqual(scratchAppFor([a], undefined), undefined);
    assert.strictEqual(scratchAppFor([a], ''), undefined);
  });

  test('standalone for an id that is no longer in the workspace', () => {
    assert.strictEqual(scratchAppFor([a, b], 'gone'), undefined);
    assert.strictEqual(scratchAppFor([], 'a'), undefined);
  });
});

suite('ScratchManager: the stored app id', () => {
  let tmpRoot: string;
  setup(() => { tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-scratchid-')); });
  teardown(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  test('setAppId and getAppId round-trip under the existing key', async () => {
    const state = fakeMemento();
    const manager = new ScratchManager(tmpRoot, state);
    await manager.setAppId('/s/scratch1.al', 'app-1');
    assert.strictEqual(manager.getAppId('/s/scratch1.al'), 'app-1');
    assert.deepStrictEqual(state.keys(), ['alchemist.scratchApp./s/scratch1.al']);
  });

  test('the id is per file', async () => {
    const manager = new ScratchManager(tmpRoot, fakeMemento());
    await manager.setAppId('/s/scratch1.al', 'app-1');
    assert.strictEqual(manager.getAppId('/s/scratch2.al'), undefined);
  });

  test('undefined removes the key', async () => {
    const state = fakeMemento();
    const manager = new ScratchManager(tmpRoot, state);
    await manager.setAppId('/s/scratch1.al', 'app-1');
    await manager.setAppId('/s/scratch1.al', undefined);
    assert.strictEqual(manager.getAppId('/s/scratch1.al'), undefined);
    assert.deepStrictEqual(state.keys(), []);
  });

  test('with no memento every file is standalone and setAppId does not throw', async () => {
    const manager = new ScratchManager(tmpRoot);
    await manager.setAppId('/s/scratch1.al', 'app-1');
    assert.strictEqual(manager.getAppId('/s/scratch1.al'), undefined);
  });

  test('a new scratch file starts standalone, with no prompt', async () => {
    const stubs = stubber();
    let asked = 0;
    stubs.set(vscode.window, 'showQuickPick', async () => { asked++; return undefined; });
    try {
      const state = fakeMemento();
      const manager = new ScratchManager(tmpRoot, state);
      await manager.newScratchFile(tmpRoot);
      assert.strictEqual(asked, 0);
      assert.strictEqual(manager.getAppId(path.join(manager.getScratchDir(), 'scratch1', 'scratch1.al')), undefined);
      assert.deepStrictEqual(state.keys(), []);
    } finally {
      stubs.restore();
    }
  });
});

suite('ScratchManager: listScratchFiles and Open Scratch File', () => {
  let tmpRoot: string;
  let manager: ScratchManager;
  const stubs = stubber();

  /** Writes a scratch bundle whose file was modified `minutesAgo` minutes ago. */
  function bundle(name: string, text: string, minutesAgo: number): string {
    const dir = path.join(manager.getScratchDir(), name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}.al`);
    fs.writeFileSync(file, text);
    const when = new Date(Date.now() - minutesAgo * 60_000);
    fs.utimesSync(file, when, when);
    return file;
  }

  setup(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-scratchlist-'));
    manager = new ScratchManager(tmpRoot);
  });
  teardown(() => {
    stubs.restore();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test('an empty scratch dir gives no files', () => {
    assert.deepStrictEqual(manager.listScratchFiles(), []);
  });

  test('newest first, labelled by file name', () => {
    const old = bundle('scratch1', 'codeunit 50000 A { }', 30);
    const newest = bundle('scratch2', 'codeunit 50000 B { }', 1);
    const middle = bundle('scratch3', 'codeunit 50000 C { }', 10);
    const files = manager.listScratchFiles();
    assert.deepStrictEqual(files.map(f => f.path), [newest, middle, old]);
    assert.deepStrictEqual(files.map(f => f.label), ['scratch2.al', 'scratch3.al', 'scratch1.al']);
  });

  test('a dir without an .al file is skipped, and so is a loose file', () => {
    bundle('scratch1', 'codeunit 50000 A { }', 1);
    fs.mkdirSync(path.join(manager.getScratchDir(), 'scratch2'));
    fs.writeFileSync(path.join(manager.getScratchDir(), 'scratch2', 'app.json'), '{}');
    fs.writeFileSync(path.join(manager.getScratchDir(), 'notes.txt'), 'x');
    assert.deepStrictEqual(manager.listScratchFiles().map(f => f.label), ['scratch1.al']);
  });

  test('the description is the first non-blank line after the first begin', () => {
    bundle('scratch1', 'codeunit 50000 A\n{\n    trigger OnRun()\n    begin\n\n   \n        Message(\'Hi\');\n        Error(\'no\');\n    end;\n}', 1);
    assert.strictEqual(manager.listScratchFiles()[0].description, "Message('Hi');");
  });

  test('the description is empty for a file with no begin', () => {
    bundle('scratch1', 'table 50000 T\n{\n}', 1);
    assert.strictEqual(manager.listScratchFiles()[0].description, '');
  });

  test('the description is empty when nothing follows the begin', () => {
    bundle('scratch1', 'codeunit 50000 A { trigger OnRun() begin\n\n', 1);
    assert.strictEqual(manager.listScratchFiles()[0].description, '');
  });

  test('the description is cut at 60 characters', () => {
    bundle('scratch1', `begin\n    ${'x'.repeat(100)}\nend;`, 1);
    assert.strictEqual(manager.listScratchFiles()[0].description, 'x'.repeat(60));
  });

  test('the detail is the modified date', () => {
    const file = bundle('scratch1', 'begin end;', 5);
    assert.strictEqual(manager.listScratchFiles()[0].detail, fs.statSync(file).mtime.toLocaleString());
  });

  test('Open Scratch File lists the files and opens the picked one', async () => {
    bundle('scratch1', 'begin\n  a := 1;\nend;', 10);
    const second = bundle('scratch2', 'begin\n  b := 2;\nend;', 1);
    let offered: any[] = [];
    const opened: string[] = [];
    stubs.set(vscode.window, 'showQuickPick', async (items: any[]) => { offered = items; return items[0]; });
    stubs.set(vscode.workspace, 'openTextDocument', async (file: string) => { opened.push(file); return {}; });
    await manager.openScratchFile(tmpRoot);
    assert.deepStrictEqual(offered.map(i => i.label), ['scratch2.al', 'scratch1.al']);
    assert.strictEqual(offered[0].description, 'b := 2;');
    assert.deepStrictEqual(opened, [second]);
  });

  test('with no scratch file the pick offers New Scratch File, which creates one', async () => {
    let offered: any[] = [];
    stubs.set(vscode.window, 'showQuickPick', async (items: any[]) => { offered = items; return items[0]; });
    await manager.openScratchFile(tmpRoot);
    assert.deepStrictEqual(offered.map(i => i.label), ['New Scratch File']);
    assert.ok(fs.existsSync(path.join(manager.getScratchDir(), 'scratch1', 'scratch1.al')));
  });

  test('a cancelled pick opens and creates nothing', async () => {
    bundle('scratch1', 'begin end;', 1);
    const opened: string[] = [];
    stubs.set(vscode.window, 'showQuickPick', async () => undefined);
    stubs.set(vscode.workspace, 'openTextDocument', async (file: string) => { opened.push(file); return {}; });
    await manager.openScratchFile(tmpRoot);
    assert.deepStrictEqual(opened, []);
    assert.deepStrictEqual(fs.readdirSync(manager.getScratchDir()), ['scratch1']);
  });
});

suite('ScratchManager: move and delete', () => {
  let tmpRoot: string;
  let workspace: string;
  let state: ReturnType<typeof fakeMemento>;
  let manager: ScratchManager;
  let filePath: string;
  let bundleDir: string;
  let calls: string[];
  let warnings: string[];
  let errors: string[];
  const stubs = stubber();
  const TEXT = 'codeunit 50000 Scratch\n{\n    trigger OnRun()\n    begin\n    end;\n}';

  /** Makes scratch1 the active editor, with a generated app.json and a stored app id. */
  async function activeScratch(text = TEXT): Promise<void> {
    await manager.newScratchFile(tmpRoot);
    prepareScratchApp(filePath);
    await manager.setAppId(filePath, 'app-1');
    calls.length = 0;
    stubs.set(vscode.window, 'activeTextEditor', activeEditorFor(filePath, text));
  }
  const saveTo = (target: string | undefined) =>
    stubs.set(vscode.window, 'showSaveDialog', async () => target === undefined ? undefined : { fsPath: target });
  const answer = (value: string | undefined) =>
    stubs.set(vscode.window, 'showWarningMessage', async (message: string) => { warnings.push(message); return value; });
  const untouched = () => {
    assert.ok(fs.existsSync(filePath), 'the scratch file stays');
    assert.ok(fs.existsSync(path.join(bundleDir, 'app.json')), 'its app.json stays');
    assert.strictEqual(manager.getAppId(filePath), 'app-1', 'the stored app id stays');
    assert.deepStrictEqual(calls, [], 'no editor is closed or opened');
  };

  setup(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-scratchmove-'));
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-scratchws-'));
    state = fakeMemento();
    manager = new ScratchManager(tmpRoot, state);
    bundleDir = path.join(manager.getScratchDir(), 'scratch1');
    filePath = path.join(bundleDir, 'scratch1.al');
    calls = [];
    warnings = [];
    errors = [];
    stubs.set(vscode.commands, 'executeCommand', async (id: string) => { calls.push(id); });
    stubs.set(vscode.workspace, 'openTextDocument', async (uri: any) => {
      calls.push(`open:${uri.fsPath}:scratch ${fs.existsSync(filePath) ? 'there' : 'gone'}`);
      return {};
    });
    stubs.set(vscode.window, 'showErrorMessage', (message: string) => { errors.push(message); });
    answer(undefined);
  });
  teardown(() => {
    stubs.restore();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  test('move writes the target, closes the scratch editor, removes the scratch copy, then opens the target', async () => {
    await activeScratch();
    const target = path.join(workspace, 'Moved.al');
    saveTo(target);
    await manager.saveScratchAs();
    assert.strictEqual(fs.readFileSync(target, 'utf-8'), TEXT);
    assert.deepStrictEqual(calls, ['workbench.action.revertAndCloseActiveEditor', `open:${target}:scratch gone`]);
    assert.ok(!fs.existsSync(bundleDir), 'file, app.json and the bundle dir are gone');
    assert.strictEqual(manager.getAppId(filePath), undefined);
    assert.deepStrictEqual(state.keys(), []);
    assert.deepStrictEqual(errors, []);
  });

  test('move writes the buffer text, not what is on disk', async () => {
    await activeScratch('// unsaved edit');
    const target = path.join(workspace, 'Moved.al');
    saveTo(target);
    await manager.saveScratchAs();
    assert.strictEqual(fs.readFileSync(target, 'utf-8'), '// unsaved edit');
  });

  test('when the write throws everything stays in place and the error is shown', async () => {
    await activeScratch();
    saveTo(path.join(workspace, 'no-such-dir', 'Moved.al'));
    await manager.saveScratchAs();
    untouched();
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0], /^The scratch file was not moved: .*ENOENT/);
  });

  test('a cancelled save dialog changes nothing', async () => {
    await activeScratch();
    saveTo(undefined);
    await manager.saveScratchAs();
    untouched();
    assert.deepStrictEqual(errors, []);
  });

  test('a target inside the scratch folder is refused', async () => {
    await activeScratch();
    saveTo(filePath);
    await manager.saveScratchAs();
    untouched();
    assert.strictEqual(fs.readFileSync(filePath, 'utf-8').includes('Scratch'), true);
    assert.deepStrictEqual(warnings, ['Pick a folder outside the scratch folder.']);
  });

  test('move leaves a bundle dir that holds another file', async () => {
    await activeScratch();
    fs.writeFileSync(path.join(bundleDir, 'notes.txt'), 'keep me');
    saveTo(path.join(workspace, 'Moved.al'));
    await manager.saveScratchAs();
    assert.deepStrictEqual(fs.readdirSync(bundleDir), ['notes.txt']);
  });

  test('the old first-line comment is plain text: not app-bound, and moved unchanged', async () => {
    const old = `//alchemist: project\n${TEXT}`;
    await manager.newScratchFile(tmpRoot);
    fs.writeFileSync(filePath, old);
    stubs.set(vscode.window, 'activeTextEditor', activeEditorFor(filePath, old));
    assert.strictEqual(manager.getAppId(filePath), undefined);
    assert.strictEqual(scratchAppFor([makeApp()], manager.getAppId(filePath)), undefined);
    const target = path.join(workspace, 'Moved.al');
    saveTo(target);
    await manager.saveScratchAs();
    assert.strictEqual(fs.readFileSync(target, 'utf-8'), old);
  });

  test('move on a non-scratch file warns and does nothing', async () => {
    const project = path.join(workspace, 'Project.al');
    fs.writeFileSync(project, TEXT);
    stubs.set(vscode.window, 'activeTextEditor', activeEditorFor(project, TEXT));
    let asked = 0;
    stubs.set(vscode.window, 'showSaveDialog', async () => { asked++; return undefined; });
    await manager.saveScratchAs();
    assert.deepStrictEqual(warnings, ['No active scratch file to move.']);
    assert.strictEqual(asked, 0);
    assert.deepStrictEqual(calls, []);
    assert.ok(fs.existsSync(project));
  });

  test('move with no active editor warns', async () => {
    stubs.set(vscode.window, 'activeTextEditor', undefined);
    await manager.saveScratchAs();
    assert.deepStrictEqual(warnings, ['No active scratch file to move.']);
  });

  test('delete asks first, with a modal warning', async () => {
    await activeScratch();
    let options: any;
    let buttons: string[] = [];
    stubs.set(vscode.window, 'showWarningMessage', async (message: string, opts: any, ...items: string[]) => {
      warnings.push(message); options = opts; buttons = items; return undefined;
    });
    await manager.deleteScratchFile();
    assert.deepStrictEqual(warnings, ['Delete scratch1.al? This cannot be undone.']);
    assert.deepStrictEqual(options, { modal: true });
    assert.deepStrictEqual(buttons, ['Delete']);
  });

  test('delete without confirmation deletes nothing', async () => {
    await activeScratch();
    answer(undefined);
    await manager.deleteScratchFile();
    untouched();
  });

  test('delete with confirmation removes file, app.json, dir and stored id', async () => {
    await activeScratch();
    answer('Delete');
    await manager.deleteScratchFile();
    assert.deepStrictEqual(calls, ['workbench.action.revertAndCloseActiveEditor']);
    assert.ok(!fs.existsSync(bundleDir));
    assert.deepStrictEqual(state.keys(), []);
  });

  test('delete on a non-scratch file warns and does nothing', async () => {
    const project = path.join(workspace, 'Project.al');
    fs.writeFileSync(project, TEXT);
    stubs.set(vscode.window, 'activeTextEditor', activeEditorFor(project, TEXT));
    answer('Delete');
    await manager.deleteScratchFile();
    assert.deepStrictEqual(warnings, ['No active scratch file to delete.']);
    assert.deepStrictEqual(calls, []);
    assert.ok(fs.existsSync(project));
  });
});

// AL.Runner 2.7.0's `execute` command requires `sourcePaths` entries to be
// bundle directories, not individual .al files (passing the scratch file
// itself fails with "bundle directory not found"). Each scratch file must
// therefore live in its own same-named subdirectory of alchemist-scratch/.
suite('ScratchManager — bundle directories', () => {
  let tmpRoot: string;

  setup(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'alchemist-scratch-test-'));
  });

  teardown(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test('getScratchBundleDir returns the directory containing the scratch file', () => {
    const filePath = path.join(tmpRoot, 'alchemist-scratch', 'scratch3', 'scratch3.al');
    assert.strictEqual(
      getScratchBundleDir(filePath),
      path.join(tmpRoot, 'alchemist-scratch', 'scratch3'),
    );
  });

  // AL.Runner 2.7.0 rejects a `.al` file path in sourcePaths with "bundle
  // directory not found" — the exact bug that shipped. This asserts the
  // contract against a real on-disk fixture, not just string equality:
  // the result must be an absolute path to an *existing directory*, never
  // the scratch file itself.
  test('getScratchBundleDir returns an absolute, existing directory — not the file itself', () => {
    const bundleDir = path.join(tmpRoot, 'alchemist-scratch', 'scratch5');
    fs.mkdirSync(bundleDir, { recursive: true });
    const filePath = path.join(bundleDir, 'scratch5.al');
    fs.writeFileSync(filePath, 'codeunit 50000 Scratch {}');

    const result = getScratchBundleDir(filePath);

    assert.ok(path.isAbsolute(result), `expected an absolute path, got ${result}`);
    assert.ok(!result.endsWith('.al'), `sourcePaths entry must be a directory, not a file: ${result}`);
    assert.ok(fs.statSync(result).isDirectory(), `expected an existing directory, got ${result}`);
    assert.strictEqual(result, bundleDir);
  });

  test('newScratchFile creates the file inside its own same-named subdirectory', async () => {
    const manager = new ScratchManager(tmpRoot);
    await manager.newScratchFile(tmpRoot);

    const scratchDir = manager.getScratchDir();
    assert.ok(
      fs.existsSync(path.join(scratchDir, 'scratch1', 'scratch1.al')),
      'expected alchemist-scratch/scratch1/scratch1.al to exist',
    );
    const looseAlFiles = fs.readdirSync(scratchDir).filter((f) => f.endsWith('.al'));
    assert.deepStrictEqual(looseAlFiles, [], 'no .al file should be loose directly in alchemist-scratch/');
  });

  test('migration moves a loose .al file into its own subdirectory', () => {
    const scratchDir = path.join(tmpRoot, 'alchemist-scratch');
    fs.mkdirSync(scratchDir, { recursive: true });
    fs.writeFileSync(path.join(scratchDir, 'scratch1.al'), 'codeunit 50000 Scratch {}');

    new ScratchManager(tmpRoot); // constructor performs migration

    assert.ok(!fs.existsSync(path.join(scratchDir, 'scratch1.al')), 'loose file should have moved out of alchemist-scratch/');
    assert.strictEqual(
      fs.readFileSync(path.join(scratchDir, 'scratch1', 'scratch1.al'), 'utf-8'),
      'codeunit 50000 Scratch {}',
      'migrated file should keep its original content',
    );
  });

  test('migration is idempotent — constructing twice does not nest or break', () => {
    const scratchDir = path.join(tmpRoot, 'alchemist-scratch');
    fs.mkdirSync(scratchDir, { recursive: true });
    fs.writeFileSync(path.join(scratchDir, 'scratch1.al'), 'codeunit 50000 Scratch {}');

    new ScratchManager(tmpRoot);
    new ScratchManager(tmpRoot); // running again must be a no-op for already-migrated files

    const bundleDir = path.join(scratchDir, 'scratch1');
    assert.deepStrictEqual(
      fs.readdirSync(bundleDir),
      ['scratch1.al'],
      'bundle dir must contain exactly the one file — no re-nesting',
    );
  });

  test('migration does not overwrite an existing target', () => {
    const scratchDir = path.join(tmpRoot, 'alchemist-scratch');
    const bundleDir = path.join(scratchDir, 'scratch1');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'scratch1.al'), 'ORIGINAL BUNDLED CONTENT');
    // A stray loose file at top level shares the bundled file's name.
    fs.writeFileSync(path.join(scratchDir, 'scratch1.al'), 'STRAY LOOSE CONTENT');

    new ScratchManager(tmpRoot);

    assert.strictEqual(
      fs.readFileSync(path.join(bundleDir, 'scratch1.al'), 'utf-8'),
      'ORIGINAL BUNDLED CONTENT',
      'existing bundled file must not be clobbered',
    );
    assert.strictEqual(
      fs.readFileSync(path.join(scratchDir, 'scratch1.al'), 'utf-8'),
      'STRAY LOOSE CONTENT',
      'stray loose file is left alone rather than overwriting the target',
    );
  });

  test('counter continues correctly after migration (no collision with existing scratch dirs)', async () => {
    const scratchDir = path.join(tmpRoot, 'alchemist-scratch');
    fs.mkdirSync(scratchDir, { recursive: true });
    // A gap: scratch2 is missing, scratch3 already exists.
    fs.writeFileSync(path.join(scratchDir, 'scratch1.al'), 'codeunit 50000 Scratch {}');
    fs.writeFileSync(path.join(scratchDir, 'scratch3.al'), 'codeunit 50000 Scratch {}');

    const manager = new ScratchManager(tmpRoot);
    await manager.newScratchFile(tmpRoot);

    assert.ok(
      fs.existsSync(path.join(scratchDir, 'scratch4', 'scratch4.al')),
      'next file must continue after the highest existing index (scratch4), not collide with scratch2 or scratch1',
    );
  });

  test('deleteScratchFile removes the now-empty bundle directory', async () => {
    const manager = new ScratchManager(tmpRoot);
    await manager.newScratchFile(tmpRoot);
    const bundleDir = path.join(manager.getScratchDir(), 'scratch1');
    const filePath = path.join(bundleDir, 'scratch1.al');
    assert.ok(fs.existsSync(filePath));

    const stubs = stubber();
    try {
      stubs.set(vscode.window, 'activeTextEditor', activeEditorFor(filePath));
      stubs.set(vscode.window, 'showWarningMessage', async () => 'Delete');
      await manager.deleteScratchFile();
    } finally {
      stubs.restore();
    }

    assert.ok(!fs.existsSync(filePath), 'scratch file should be deleted');
    assert.ok(!fs.existsSync(bundleDir), 'now-empty bundle directory should be removed');
  });

  test('deleteScratchFile never removes a non-empty bundle directory', async () => {
    const manager = new ScratchManager(tmpRoot);
    await manager.newScratchFile(tmpRoot);
    const bundleDir = path.join(manager.getScratchDir(), 'scratch1');
    const filePath = path.join(bundleDir, 'scratch1.al');
    // Something else lives alongside the scratch file in its bundle dir.
    fs.writeFileSync(path.join(bundleDir, 'notes.txt'), 'keep me');

    const stubs = stubber();
    try {
      stubs.set(vscode.window, 'activeTextEditor', activeEditorFor(filePath));
      stubs.set(vscode.window, 'showWarningMessage', async () => 'Delete');
      await manager.deleteScratchFile();
    } finally {
      stubs.restore();
    }

    assert.ok(!fs.existsSync(filePath), 'scratch file should still be deleted');
    assert.ok(fs.existsSync(bundleDir), 'non-empty bundle directory must survive');
    assert.ok(fs.existsSync(path.join(bundleDir, 'notes.txt')), 'unrelated file in the bundle dir must survive');
  });
});

suite('prepareScratchApp (AL Runner v3 runs app folders only)', () => {
  let dir: string;
  let file: string;
  setup(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-scratchapp-'));
    file = path.join(dir, 'scratch1.al');
    fs.writeFileSync(file, 'codeunit 50000 Scratch { trigger OnRun() begin end; }');
  });
  teardown(() => fs.rmSync(dir, { recursive: true, force: true }));
  const appJson = () => JSON.parse(fs.readFileSync(path.join(dir, 'app.json'), 'utf8'));

  test('standalone: writes an app.json and returns the bundle directory', () => {
    assert.deepStrictEqual(prepareScratchApp(file), [dir]);
    const app = appJson();
    assert.match(app.id, /^[0-9a-f-]{36}$/);
    assert.deepStrictEqual(app.dependencies, []);
    assert.ok(app.idRanges[0].from <= 50000 && app.idRanges[0].to >= 50000, 'the template codeunit id is in range');
    for (const key of ['name', 'publisher', 'version', 'runtime']) { assert.ok(app[key], key); }
  });

  test('project-aware: declares the app as a dependency and puts it first', () => {
    const app = makeApp({ path: '/ws/MyApp', id: 'aaaaaaaa-0000-0000-0000-000000000001', name: 'My App', publisher: 'Me', version: '2.3.0.0' });
    assert.deepStrictEqual(prepareScratchApp(file, app), ['/ws/MyApp', dir]);
    assert.deepStrictEqual(appJson().dependencies, [
      { id: 'aaaaaaaa-0000-0000-0000-000000000001', name: 'My App', publisher: 'Me', version: '2.3.0.0' },
    ]);
  });

  test('a later standalone run drops the dependency again', () => {
    prepareScratchApp(file, makeApp());
    prepareScratchApp(file);
    assert.deepStrictEqual(appJson().dependencies, []);
  });

  test('the scratch app id is not the id of the app it depends on', () => {
    prepareScratchApp(file, makeApp({ id: 'aaaaaaaa-0000-0000-0000-000000000001' }));
    assert.notStrictEqual(appJson().id, 'aaaaaaaa-0000-0000-0000-000000000001');
  });
});

suite('ScratchManager: generated app.json', () => {
  test('deleteScratchFile removes the generated app.json with the file', async () => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-scratchdel-'));
    const stubs = stubber();
    try {
      const manager = new ScratchManager(storage);
      await manager.newScratchFile(storage);
      const filePath = path.join(manager.getScratchDir(), 'scratch1', 'scratch1.al');
      prepareScratchApp(filePath);
      stubs.set(vscode.window, 'activeTextEditor', activeEditorFor(filePath));
      stubs.set(vscode.window, 'showWarningMessage', async () => 'Delete');
      await manager.deleteScratchFile();
      assert.ok(!fs.existsSync(path.dirname(filePath)), 'bundle directory is gone');
    } finally {
      stubs.restore();
      fs.rmSync(storage, { recursive: true, force: true });
    }
  });
});
