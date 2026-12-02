// The one-time question after the first save that ran tests in a workspace.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { askRunOnSaveOnce } from '../../src/extension';
import { SaveScope } from '../../src/testing/saveRouting';

suite('askRunOnSaveOnce', () => {
  let state: Map<string, unknown>;
  let asked: string[][];
  let writes: number;
  let warnings: string[];
  let originalWarn: typeof vscode.window.showWarningMessage;

  const memento = {
    get: (key: string) => state.get(key),
    update: async (key: string, value: unknown) => { state.set(key, value); },
  } as any;
  const answering = (answer: string | undefined) => async (...args: string[]) => { asked.push(args); return answer; };
  const writeOff = async () => { writes++; };
  const scope = (value: SaveScope) => () => value;

  setup(() => {
    state = new Map();
    asked = [];
    writes = 0;
    warnings = [];
    originalWarn = vscode.window.showWarningMessage;
    (vscode.window as any).showWarningMessage = (message: string) => { warnings.push(message); };
  });
  teardown(() => { (vscode.window as any).showWarningMessage = originalWarn; });

  test('asks the question of the spec, with its two answers', async () => {
    await askRunOnSaveOnce(memento, scope('affected'), answering(undefined), writeOff);
    assert.deepStrictEqual(asked, [[
      'ALchemist runs the affected tests when you save. Keep it on in this workspace?', 'Keep on', 'Turn off here',
    ]]);
  });

  test('asks once per workspace: the second call does not ask', async () => {
    await askRunOnSaveOnce(memento, scope('affected'), answering('Keep on'), writeOff);
    await askRunOnSaveOnce(memento, scope('affected'), answering('Turn off here'), writeOff);
    assert.strictEqual(asked.length, 1);
    assert.strictEqual(writes, 0);
  });

  test('another workspace is asked again', async () => {
    await askRunOnSaveOnce(memento, scope('affected'), answering('Keep on'), writeOff);
    state = new Map();
    await askRunOnSaveOnce(memento, scope('affected'), answering('Keep on'), writeOff);
    assert.strictEqual(asked.length, 2);
  });

  test("also asks with the scope 'all'", async () => {
    await askRunOnSaveOnce(memento, scope('all'), answering(undefined), writeOff);
    assert.strictEqual(asked.length, 1);
  });

  test('does not ask when run on save is off, and asks once it is on', async () => {
    await askRunOnSaveOnce(memento, scope('off'), answering('Turn off here'), writeOff);
    assert.strictEqual(asked.length, 0);
    assert.strictEqual(writes, 0);
    await askRunOnSaveOnce(memento, scope('affected'), answering('Keep on'), writeOff);
    assert.strictEqual(asked.length, 1);
  });

  test("'Turn off here' writes the setting once", async () => {
    await askRunOnSaveOnce(memento, scope('affected'), answering('Turn off here'), writeOff);
    assert.strictEqual(writes, 1);
    assert.deepStrictEqual(warnings, []);
  });

  for (const answer of ['Keep on', undefined]) {
    test(`'${answer}' leaves it on and does not ask again`, async () => {
      await askRunOnSaveOnce(memento, scope('affected'), answering(answer), writeOff);
      await askRunOnSaveOnce(memento, scope('affected'), answering(answer), writeOff);
      assert.strictEqual(writes, 0);
      assert.strictEqual(asked.length, 1);
    });
  }

  test('a second save while the question is open does not ask again', async () => {
    let answer!: (value: string | undefined) => void;
    const pending = (...args: string[]) => { asked.push(args); return new Promise<string | undefined>((resolve) => { answer = resolve; }); };
    const first = askRunOnSaveOnce(memento, scope('affected'), pending, writeOff);
    await askRunOnSaveOnce(memento, scope('affected'), pending, writeOff);
    assert.strictEqual(asked.length, 1);
    answer('Turn off here');
    await first;
    assert.strictEqual(writes, 1);
  });

  test('a write that throws (no workspace is open) is reported and does not crash', async () => {
    const failing = async () => { throw new Error('no workspace is opened'); };
    await askRunOnSaveOnce(memento, scope('affected'), answering('Turn off here'), failing);
    assert.deepStrictEqual(warnings, ['Run on save could not be turned off here: no workspace is opened']);
    await askRunOnSaveOnce(memento, scope('affected'), answering('Turn off here'), failing);
    assert.strictEqual(asked.length, 1, 'not asked again');
  });
});
