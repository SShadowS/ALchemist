import * as assert from 'assert';
import { menuItems } from '../../src/output/statusBar';

const idle = { running: false, runnerMissing: false, hasResults: false, hasProfile: false };
const labels = (state: Partial<typeof idle>) => menuItems({ ...idle, ...state }).map(i => i.label);
const commands = (state: Partial<typeof idle>) => menuItems({ ...idle, ...state }).map(i => i.command);

suite('menuItems: the status bar menu', () => {
  test('idle with no results: run actions and the log', () => {
    assert.deepStrictEqual(labels({}), ['Run Now', 'Run All Tests', 'Profile Test at Cursor', 'Open Scratch File...', 'Show Log']);
  });

  test('Stop is first while a run is on', () => {
    assert.deepStrictEqual(labels({ running: true }), ['Stop', 'Run Now', 'Run All Tests', 'Profile Test at Cursor', 'Open Scratch File...', 'Show Log']);
  });

  test('Open Scratch File... is in the menu, and not while there is no runner', () => {
    assert.ok(labels({}).includes('Open Scratch File...'));
    assert.ok(commands({ hasResults: true }).includes('alchemist.openScratchFile'));
    assert.ok(!labels({ runnerMissing: true }).includes('Open Scratch File...'));
  });

  test('Stop is there only while a run is on', () => {
    assert.ok(!labels({}).includes('Stop'));
    assert.ok(!labels({ hasResults: true }).includes('Stop'));
  });

  test('Focus Test and Clear Results only with results', () => {
    assert.deepStrictEqual(
      labels({ hasResults: true }),
      ['Run Now', 'Run All Tests', 'Profile Test at Cursor', 'Focus Test...', 'Clear Results', 'Open Scratch File...', 'Show Log'],
    );
    assert.deepStrictEqual(
      labels({ running: true, hasResults: true }),
      ['Stop', 'Run Now', 'Run All Tests', 'Profile Test at Cursor', 'Focus Test...', 'Clear Results', 'Open Scratch File...', 'Show Log'],
    );
  });

  test('with no runner: the two runner actions and no run action', () => {
    assert.deepStrictEqual(labels({ runnerMissing: true }), ['Open Install Guide', 'Find AL Runner Again']);
    assert.deepStrictEqual(labels({ runnerMissing: true, running: true, hasResults: true }), ['Open Install Guide', 'Find AL Runner Again']);
  });

  test('Profile Test at Cursor follows Run All Tests, and is not there without a runner', () => {
    const l = labels({});
    assert.strictEqual(l[l.indexOf('Run All Tests') + 1], 'Profile Test at Cursor');
    assert.ok(commands({}).includes('alchemist.profileTest'));
    assert.ok(!labels({ runnerMissing: true }).includes('Profile Test at Cursor'));
  });

  test('Show Record Operations follows Profile Test at Cursor, only after a profile run', () => {
    assert.ok(!labels({}).includes('Show Record Operations'));
    const l = labels({ hasProfile: true });
    assert.strictEqual(l[l.indexOf('Profile Test at Cursor') + 1], 'Show Record Operations');
    assert.ok(commands({ hasProfile: true }).includes('alchemist.showRecordOperations'));
    assert.ok(!labels({ hasProfile: true, runnerMissing: true }).includes('Show Record Operations'));
  });

  test('every item runs a command', () => {
    assert.deepStrictEqual(commands({ running: true, hasResults: true }), [
      'alchemist.stopRun', 'alchemist.runNow', 'alchemist.runAll', 'alchemist.profileTest',
      'alchemist.focusTest', 'alchemist.clearDecorations', 'alchemist.openScratchFile', 'alchemist.showLog',
    ]);
    assert.deepStrictEqual(commands({ runnerMissing: true }), ['alchemist.openInstallGuide', 'alchemist.findRunner']);
  });
});
