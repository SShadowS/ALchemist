// package.json against the redesign spec: settings, commands, palette entries, keys, debugger.
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../../..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const contributes = manifest.contributes;
const commands: Array<{ command: string; title: string; category?: string }> = contributes.commands;
const commandIds = commands.map(c => c.command);
const palette: Array<{ command: string; when: string }> = contributes.menus.commandPalette;
const keybindings: Array<{ command: string; key: string; when?: string }> = contributes.keybindings;

const paletteWhen = (command: string) => palette.find(p => p.command === command)?.when;
const binding = (command: string) => keybindings.find(k => k.command === command);

suite('package.json', () => {
  test('every colour default is hex: VS Code drops an rgba() default without a word', () => {
    for (const c of contributes.colors as Array<{ id: string; defaults: Record<string, string> }>) {
      for (const [theme, value] of Object.entries(c.defaults)) {
        assert.match(value, /^#([0-9a-f]{6}|[0-9a-f]{8})$/i, `${c.id} ${theme}`);
      }
    }
  });

  test('the settings are exactly the five of the spec', () => {
    assert.deepStrictEqual(Object.keys(contributes.configuration.properties).sort(), [
      'alchemist.alRunnerPath',
      'alchemist.runOnSave',
      'alchemist.scratchRunOnType',
      'alchemist.showHitCounts',
      'alchemist.showInlineValues',
      'alchemist.showScratchCoverage',
      'alchemist.stopAfterFirstFailure',
      'alchemist.tddMode',
      'alchemist.testTimeoutSecs',
    ]);
  });

  test('stop after the first failure is off, and the test time limit is 0 (the runner\'s own) by default', () => {
    const stop = contributes.configuration.properties['alchemist.stopAfterFirstFailure'];
    assert.strictEqual(stop.type, 'boolean');
    assert.strictEqual(stop.default, false);
    const limit = contributes.configuration.properties['alchemist.testTimeoutSecs'];
    assert.strictEqual(limit.type, 'number');
    assert.strictEqual(limit.default, 0);
    assert.strictEqual(limit.minimum, 0);
  });

  test('runOnSave is affected, all or off, and affected by default', () => {
    const runOnSave = contributes.configuration.properties['alchemist.runOnSave'];
    assert.deepStrictEqual(runOnSave.enum, ['affected', 'all', 'off']);
    assert.strictEqual(runOnSave.default, 'affected');
    assert.strictEqual(runOnSave.type, 'string');
  });

  test('TDD mode is off by default: with it on a misspelled name is a stub, not a compile error', () => {
    const setting = contributes.configuration.properties['alchemist.tddMode'];
    assert.strictEqual(setting.type, 'boolean');
    assert.strictEqual(setting.default, false);
  });

  test('the four switches are booleans that are on by default', () => {
    for (const key of ['showInlineValues', 'showHitCounts', 'showScratchCoverage', 'scratchRunOnType']) {
      const setting = contributes.configuration.properties[`alchemist.${key}`];
      assert.strictEqual(setting.type, 'boolean', key);
      assert.strictEqual(setting.default, true, key);
    }
  });

  test('every command has the category ALchemist and a title without the prefix', () => {
    for (const c of commands) {
      assert.strictEqual(c.category, 'ALchemist', c.command);
      assert.ok(!c.title.startsWith('ALchemist'), `${c.command}: ${c.title}`);
    }
  });

  test('the renamed commands have their new ids and titles', () => {
    const title = (id: string) => commands.find(c => c.command === id)?.title;
    assert.strictEqual(title('alchemist.runAll'), 'Run All Tests');
    assert.strictEqual(title('alchemist.showLog'), 'Show Log');
    assert.strictEqual(title('alchemist.runNow'), 'Run Now');
    assert.strictEqual(title('alchemist.stopRun'), 'Stop Run');
    assert.strictEqual(title('alchemist.profileTest'), 'Profile Test at Cursor');
    assert.strictEqual(title('alchemist.rerunWithSeed'), 'Run Again with Same Seed');
    assert.strictEqual(binding('alchemist.rerunWithSeed'), undefined);
    assert.strictEqual(title('alchemist.showRecordOperations'), 'Show Record Operations');
    assert.strictEqual(title('alchemist.showRecordTimeline'), 'Show Record Timeline');
    assert.ok(!commandIds.includes('alchemist.runWiderScope'));
    assert.ok(!commandIds.includes('alchemist.showOutput'));
  });

  test('the commands are exactly those of the spec', () => {
    assert.deepStrictEqual([...commandIds].sort(), [
      'alchemist.clearDecorations',
      'alchemist.deleteScratchFile',
      'alchemist.focusTest',
      'alchemist.iterationNext',
      'alchemist.iterationPrev',
      'alchemist.iterationShowAll',
      'alchemist.iterationTable',
      'alchemist.newScratchFile',
      'alchemist.openScratchFile',
      'alchemist.profileTest',
      'alchemist.rerunWithSeed',
      'alchemist.runAll',
      'alchemist.runNow',
      'alchemist.saveScratchAs',
      'alchemist.selectScratchApp',
      'alchemist.showLog',
      'alchemist.showMenu',
      'alchemist.showRecordOperations',
      'alchemist.showRecordTimeline',
      'alchemist.stopRun',
    ]);
  });

  test('the scratch commands have the titles of the spec, and Toggle Project Context is gone', () => {
    const title = (id: string) => commands.find(c => c.command === id)?.title;
    assert.strictEqual(title('alchemist.openScratchFile'), 'Open Scratch File...');
    assert.strictEqual(title('alchemist.selectScratchApp'), 'Select Scratch App...');
    assert.strictEqual(title('alchemist.saveScratchAs'), 'Move Scratch File to Workspace...');
    assert.strictEqual(title('alchemist.deleteScratchFile'), 'Delete Scratch File');
    assert.ok(!commandIds.includes('alchemist.toggleProjectContext'));
    assert.ok(!JSON.stringify(manifest).includes('toggleProjectContext'));
  });

  test('no command is contributed twice', () => {
    assert.strictEqual(new Set(commandIds).size, commandIds.length);
  });

  test('every contributed command is registered in the source', () => {
    const source = ['src/extension.ts', 'src/iteration/iterationCommands.ts']
      .map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
    for (const id of commandIds) {
      assert.ok(source.includes(`'${id}'`), `${id} is not registered`);
    }
  });

  test('the palette entries carry the when of the spec', () => {
    const expected: Record<string, string> = {
      'alchemist.runNow': 'editorLangId == al',
      'alchemist.runAll': 'editorLangId == al',
      'alchemist.profileTest': 'editorLangId == al',
      'alchemist.rerunWithSeed': 'alchemist.hasSeed',
      'alchemist.showRecordOperations': 'alchemist.hasProfile',
      'alchemist.showRecordTimeline': 'alchemist.hasResults',
      'alchemist.stopRun': 'alchemist.running',
      'alchemist.focusTest': 'alchemist.hasResults',
      'alchemist.clearDecorations': 'alchemist.hasResults',
      'alchemist.selectScratchApp': 'alchemist.isScratchFile',
      'alchemist.saveScratchAs': 'alchemist.isScratchFile',
      'alchemist.deleteScratchFile': 'alchemist.isScratchFile',
      'alchemist.iterationNext': 'alchemist.hasIterationData',
      'alchemist.iterationPrev': 'alchemist.hasIterationData',
      'alchemist.iterationShowAll': 'alchemist.hasIterationData',
      'alchemist.iterationTable': 'alchemist.hasIterationData',
      'alchemist.showMenu': 'false',
    };
    for (const [command, when] of Object.entries(expected)) {
      assert.strictEqual(paletteWhen(command), when, command);
    }
  });

  test('Show Log, New Scratch File and Open Scratch File are always in the palette', () => {
    assert.strictEqual(paletteWhen('alchemist.showLog'), undefined);
    assert.strictEqual(paletteWhen('alchemist.newScratchFile'), undefined);
    assert.strictEqual(paletteWhen('alchemist.openScratchFile'), undefined);
  });

  test('the palette has an entry for every command of the spec that carries a when, and no other', () => {
    assert.strictEqual(palette.length, 17);
  });

  test('every palette entry and every keybinding names a contributed command, once', () => {
    for (const entry of [...palette, ...keybindings]) {
      assert.ok(commandIds.includes(entry.command), entry.command);
    }
    assert.strictEqual(new Set(palette.map(p => p.command)).size, palette.length);
    assert.strictEqual(new Set(keybindings.map(k => k.key)).size, keybindings.length);
  });

  test('every keybinding is for a focused AL editor', () => {
    for (const k of keybindings) {
      assert.ok(k.when?.startsWith('editorTextFocus && editorLangId == al'), `${k.key}: ${k.when}`);
    }
  });

  test('the keys are those of the spec', () => {
    const AL = 'editorTextFocus && editorLangId == al';
    const expected: Array<[string, string, string]> = [
      ['ctrl+shift+a r', 'alchemist.runNow', AL],
      ['ctrl+shift+a shift+r', 'alchemist.runAll', AL],
      ['ctrl+shift+a s', 'alchemist.stopRun', `${AL} && alchemist.running`],
      ['ctrl+shift+a f', 'alchemist.focusTest', `${AL} && alchemist.hasResults`],
      ['ctrl+shift+a c', 'alchemist.clearDecorations', AL],
      ['ctrl+shift+a n', 'alchemist.newScratchFile', AL],
      ['ctrl+shift+a o', 'alchemist.openScratchFile', AL],
      ['alt+.', 'alchemist.iterationNext', `${AL} && alchemist.hasIterationData`],
      ['alt+,', 'alchemist.iterationPrev', `${AL} && alchemist.hasIterationData`],
      ['ctrl+shift+a a', 'alchemist.iterationShowAll', `${AL} && alchemist.hasIterationData`],
      ['ctrl+shift+a t', 'alchemist.iterationTable', `${AL} && alchemist.hasIterationData`],
    ];
    for (const [key, command, when] of expected) {
      assert.deepStrictEqual(binding(command), { command, key, when }, command);
    }
    assert.strictEqual(keybindings.length, expected.length);
  });

  test('no binding uses a bracket key or the old arrow chords', () => {
    for (const k of keybindings) {
      assert.ok(!/[[\]]/.test(k.key), k.key);
      assert.ok(!/ctrl\+shift\+a (left|right|home|end)$/.test(k.key), k.key);
    }
  });

  test('the debugger has no program attribute', () => {
    for (const debuggerEntry of contributes.debuggers) {
      const properties = debuggerEntry.configurationAttributes.launch.properties;
      assert.ok(!('program' in properties));
      assert.deepStrictEqual(Object.keys(properties).sort(), ['bundleDir', 'sourcePaths', 'testFilter']);
    }
  });

  test('the activation events name only contributed commands', () => {
    for (const event of manifest.activationEvents as string[]) {
      if (event.startsWith('onCommand:')) {
        assert.ok(commandIds.includes(event.slice('onCommand:'.length)), event);
      }
    }
  });

  test('a workspace with AL files activates the extension, so the Test Explorer has tests before an AL file is opened', () => {
    assert.ok((manifest.activationEvents as string[]).includes('workspaceContains:**/*.al'));
  });

  test('a restored iteration table activates the extension: VS Code derives no event for a panel serializer', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/extension.ts'), 'utf8');
    const viewType = /registerWebviewPanelSerializer\('([^']+)'/.exec(source)?.[1];
    assert.ok(viewType, 'the serializer is registered');
    assert.ok((manifest.activationEvents as string[]).includes(`onWebviewPanel:${viewType}`));
  });

  test('no text says AL.Runner or has an em dash', () => {
    const text = JSON.stringify(contributes);
    assert.ok(!text.includes('AL.Runner'));
    assert.ok(!text.includes('—'));
  });
});
