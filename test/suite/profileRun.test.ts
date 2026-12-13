import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { handleProfileResult } from '../../src/extension';
import { openProfiles, resetProfileDir } from '../../src/profile/profileFiles';
import { ExecutionResult } from '../../src/runner/outputParser';

const result = (over: Partial<ExecutionResult> = {}): ExecutionResult => ({
  mode: 'test', tests: [], messages: [], stderrOutput: [], summary: { passed: 1, failed: 0, errors: 0, total: 1 },
  coverage: [], exitCode: 0, durationMs: 1, capturedValues: [], cached: false, iterations: [], ...over,
});

/** Records what openProfiles asked of VS Code; the information message answers `answer`. */
function fakeWindow(answer?: string) {
  const calls: unknown[][] = [];
  return {
    calls,
    deps: {
      executeCommand: async (...args: unknown[]) => { calls.push(['command', args[0], (args[1] as any)?.fsPath]); },
      showInformationMessage: async (...args: unknown[]) => { calls.push(['info', ...args]); return answer; },
      showWarningMessage: async (...args: unknown[]) => { calls.push(['warn', ...args]); return undefined; },
    },
  };
}

suite('openProfiles', () => {
  const a = path.resolve('/p/1-A.alcpuprofile');
  const b = path.resolve('/p/2-B.alcpuprofile');

  test('one file opens through vscode.open', async () => {
    const { calls, deps } = fakeWindow();
    await openProfiles(deps, [a]);
    assert.deepStrictEqual(calls, [['command', 'vscode.open', a]]);
  });

  test('two files open nothing and say how many there are', async () => {
    const { calls, deps } = fakeWindow();
    await openProfiles(deps, [a, b]);
    assert.deepStrictEqual(calls, [['info', '2 profiles written, one per app.', 'Open Folder']]);
  });

  test('Open Folder reveals the first file', async () => {
    const { calls, deps } = fakeWindow('Open Folder');
    await openProfiles(deps, [a, b]);
    assert.deepStrictEqual(calls[1], ['command', 'revealFileInOS', a]);
  });

  test('no file: one warning', async () => {
    const { calls, deps } = fakeWindow();
    await openProfiles(deps, []);
    assert.deepStrictEqual(calls, [['warn', 'The run wrote no profile. See the log.']]);
  });

  test('only names that end in .alcpuprofile count', async () => {
    const { calls, deps } = fakeWindow();
    await openProfiles(deps, [path.resolve('/p/summary.txt'), a]);
    assert.deepStrictEqual(calls, [['command', 'vscode.open', a]]);
    const none = fakeWindow();
    await openProfiles(none.deps, [path.resolve('/p/summary.txt')]);
    assert.strictEqual(none.calls[0][0], 'warn');
  });
});

suite('resetProfileDir', () => {
  test('removes the old files and returns a folder that exists', () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alc-prof-')), 'profiles');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '1-Old.alcpuprofile'), '{}');
    assert.strictEqual(resetProfileDir(dir), dir);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
  });

  test('makes a folder that is not there yet', () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alc-prof-')), 'a', 'profiles');
    assert.strictEqual(resetProfileDir(dir), dir);
    assert.ok(fs.statSync(dir).isDirectory());
  });
});

suite('handleProfileResult', () => {
  function deps() {
    const calls: string[] = [];
    const record = (name: string) => (...args: any[]) => { calls.push(`${name} ${args.map(a => typeof a === 'string' ? a : '').join(' ').trim()}`.trim()); };
    return {
      calls,
      deps: {
        status: { setResult: record('setResult'), setFocus: record('setFocus'), clearResult: record('clearResult') },
        log: { appendLine: record('appendLine'), displayResult: record('displayResult') },
        problems: { set: record('problems') },
        // Not part of the type: a profile run must never reach it.
        manager: new Proxy({}, { get: (_t, prop) => record(`manager.${String(prop)}`) }),
      },
    };
  }

  test('sets the status result and logs under the app name', () => {
    const { calls, deps: d } = deps();
    handleProfileResult(d, result(), { id: 'x', name: 'MyApp', path: '/a' } as any);
    assert.deepStrictEqual(calls, ['setResult', 'displayResult MyApp']);
  });

  test('without an app the log says tests', () => {
    const { calls, deps: d } = deps();
    handleProfileResult(d, result(), undefined);
    assert.deepStrictEqual(calls, ['setResult', 'displayResult tests']);
  });

  test('compile errors go to Problems; no stale clearing and no paint', () => {
    const { calls, deps: d } = deps();
    const compileErrors = [{ file: path.resolve('/a/src/X.al'), line: 2, column: 3, message: 'bad', code: 'AL0001' }];
    handleProfileResult(d, result({ compileErrors, summary: undefined }), undefined);
    assert.deepStrictEqual(calls, ['problems', 'setResult', 'displayResult tests']);
    assert.ok(!calls.some(c => c.startsWith('manager.')));
  });
});
