import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { compareSemver, parseRunnerVersion, RunnerLocator, runnersOnPath, MIN_AL_RUNNER_VERSION, NEWEST_TESTED_AL_RUNNER_VERSION, untestedNote } from '../../src/runner/runnerLocator';

const V3 = 'al-runner 3.0.0-alpha.18 (471e86f18)\n';
const EDGE = 'al-runner 3.0.0-alpha.18+edge.20261225 (c45721d7d)\n';
const V2 = 'al-runner v2.12.0\n';

/** A fake launcher: `<path> --version` answers from `versions`. */
function fakeExec(versions: Record<string, string>) {
  const calls: string[] = [];
  const exec = async (file: string, args: string[]): Promise<string> => {
    calls.push(file);
    return args.join(' ') === '--version' ? (versions[file] ?? '') : '';
  };
  return { exec, calls };
}

suite('runnersOnPath', () => {
  let dir: string;
  setup(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alchemist-path-')); });
  teardown(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (folder: string, name: string) => {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
    fs.writeFileSync(path.join(dir, folder, name), '');
    return path.join(dir, folder, name);
  };

  test('a runner in a folder with a non-ASCII name is found, with its name as it is', () => {
    const runner = put('revJø', 'al-runner.exe');
    assert.deepStrictEqual(runnersOnPath(path.join(dir, 'revJø'), ['.exe']), [runner]);
  });

  test('every copy, in PATH order; a folder without one, a missing folder, an empty and a repeated entry give none', () => {
    const b = put('b', 'al-runner.exe'), a = put('a', 'al-runner.exe');
    fs.mkdirSync(path.join(dir, 'empty'));
    const entries = [path.join(dir, 'b'), '', path.join(dir, 'empty'), path.join(dir, 'gone'), path.join(dir, 'a'), path.join(dir, 'b')];
    assert.deepStrictEqual(runnersOnPath(entries.join(path.delimiter), ['.exe']), [b, a]);
  });

  test('a quoted entry is read, and a folder named al-runner.exe is not a runner', () => {
    const runner = put('q', 'al-runner.exe');
    fs.mkdirSync(path.join(dir, 'd', 'al-runner.exe'), { recursive: true });
    assert.deepStrictEqual(runnersOnPath([`"${path.join(dir, 'q')}"`, path.join(dir, 'd')].join(path.delimiter), ['.exe']), [runner]);
  });

  test('the extensions are tried in their order; none (not Windows) is the bare name', () => {
    const cmd = put('w', 'al-runner.cmd'), exe = put('w', 'al-runner.exe'), bare = put('u', 'al-runner');
    assert.deepStrictEqual(runnersOnPath(path.join(dir, 'w'), ['.exe', '.cmd']), [exe, cmd]);
    assert.deepStrictEqual(runnersOnPath(path.join(dir, 'u'), ['']), [bare]);
  });
});

suite('AL Runner version gate', () => {
  test('minimum is the alpha ALchemist was verified against', () => {
    assert.strictEqual(MIN_AL_RUNNER_VERSION, '3.0.0-alpha.18');
  });

  test('an older alpha is too old, a newer alpha and the release are not', () => {
    assert.ok(compareSemver('3.0.0-alpha.9', MIN_AL_RUNNER_VERSION) < 0, 'alpha.9 < alpha.18: numeric, not lexical');
    assert.ok(compareSemver('3.0.0-alpha.17', MIN_AL_RUNNER_VERSION) < 0);
    assert.ok(compareSemver('3.0.0-alpha.19', MIN_AL_RUNNER_VERSION) > 0);
    assert.ok(compareSemver('3.0.0-beta.1', MIN_AL_RUNNER_VERSION) > 0);
    assert.ok(compareSemver('3.0.0', MIN_AL_RUNNER_VERSION) > 0);
    assert.ok(compareSemver('3.0.1-alpha.1', MIN_AL_RUNNER_VERSION) > 0);
    assert.ok(compareSemver('2.12.0', MIN_AL_RUNNER_VERSION) < 0);
  });

  test('a runner newer than the newest tested one gets a note that names both versions', () => {
    assert.strictEqual(untestedNote(NEWEST_TESTED_AL_RUNNER_VERSION), undefined);
    assert.strictEqual(untestedNote(undefined), undefined);
    assert.strictEqual(untestedNote('3.0.0-alpha.18'), undefined);
    const note = untestedNote('3.0.0-alpha.19');
    assert.ok(note?.includes('3.0.0-alpha.19') && note.includes(NEWEST_TESTED_AL_RUNNER_VERSION), note);
    assert.ok(untestedNote('3.0.0'));
  });

  test('an edge build reads as its base version: its features are found by `capabilities`, not by version', () => {
    assert.strictEqual(parseRunnerVersion(EDGE), '3.0.0-alpha.18');
    assert.strictEqual(untestedNote(parseRunnerVersion(EDGE)), undefined);
  });

  test('compareSemver orders by major, then minor, then patch', () => {
    assert.ok(compareSemver('2.12.0', '3.0.0') < 0);
    assert.ok(compareSemver('3.0.0', '3.0.0') === 0);
    assert.ok(compareSemver('10.0.0', '9.9.9') > 0, 'numeric compare, not lexical');
  });

  test('compareSemver puts a pre-release before its release, and orders pre-releases by part', () => {
    assert.ok(compareSemver('3.0.0-alpha.16', '3.0.0') < 0);
    assert.strictEqual(compareSemver('3.0.0-alpha.16', '3.0.0-alpha.16'), 0);
    assert.ok(compareSemver('3.0.0-alpha', '3.0.0-alpha.1') < 0, 'fewer parts come first');
    assert.ok(compareSemver('3.0.0-alpha.2', '3.0.0-alpha.10') < 0);
    assert.ok(compareSemver('3.0.0-rc.1', '3.0.0-beta.9') > 0);
  });

  test('compareSemver zero-pads a short version instead of producing NaN', () => {
    assert.strictEqual(compareSemver('3.0', '3.0.0'), 0);
    assert.ok(compareSemver('2', '2.0.1') < 0);
  });

  test('parseRunnerVersion reads v3 and v2 output', () => {
    assert.strictEqual(parseRunnerVersion(V3), '3.0.0-alpha.18');
    assert.strictEqual(parseRunnerVersion(V2), '2.12.0');
    assert.strictEqual(parseRunnerVersion('command not found'), undefined);
  });

  test('parseRunnerVersion reads only the first line: v3 lists other copies after it', () => {
    const out = 'al-runner 3.0.0-alpha.16 (ac03f7325)\nalso on PATH: C:/x/al-runner.exe: al-runner v2.12.0\n';
    assert.strictEqual(parseRunnerVersion(out), '3.0.0-alpha.16');
    assert.strictEqual(parseRunnerVersion('\nal-runner v2.12.0'), undefined);
  });
});

suite('RunnerLocator', () => {
  test('a configured v3 path wins and PATH is not searched', async () => {
    const { exec, calls } = fakeExec({ 'C:/mine/al-runner.exe': V3, 'C:/path/al-runner.exe': V3 });
    let searched = false;
    const locator = new RunnerLocator(() => 'C:/mine/al-runner.exe', exec, () => { searched = true; return ['C:/path/al-runner.exe']; });
    assert.strictEqual(await locator.locate(), 'C:/mine/al-runner.exe');
    assert.ok(!searched);
    assert.deepStrictEqual(calls, ['C:/mine/al-runner.exe']);
    assert.strictEqual(locator.getPath(), 'C:/mine/al-runner.exe');
    assert.strictEqual(locator.getVersion(), '3.0.0-alpha.18');
  });

  test('the version is that of the runner found on PATH, not of a skipped v2', async () => {
    const { exec } = fakeExec({ 'C:/old/al-runner.exe': V2, 'C:/new/al-runner.exe': 'al-runner 3.0.0-alpha.18\n' });
    const locator = new RunnerLocator(() => '', exec, () => ['C:/old/al-runner.exe', 'C:/new/al-runner.exe']);
    await locator.locate();
    assert.strictEqual(locator.getVersion(), '3.0.0-alpha.18');
  });

  test('a configured 3.0.0-alpha.17 is refused', async () => {
    const { exec } = fakeExec({ 'C:/a17/al-runner.exe': 'al-runner 3.0.0-alpha.17 (c74b8974d)\n' });
    const locator = new RunnerLocator(() => 'C:/a17/al-runner.exe', exec);
    await assert.rejects(locator.locate(), /3\.0\.0-alpha\.17.*3\.0\.0-alpha\.18 or newer/s);
  });

  test('a configured v2 path is an error that names the version found', async () => {
    const { exec } = fakeExec({ 'C:/old/al-runner.exe': V2 });
    const locator = new RunnerLocator(() => 'C:/old/al-runner.exe', exec);
    await assert.rejects(locator.locate(), /C:\/old\/al-runner\.exe.*2\.12\.0.*3\.0\.0/s);
    assert.strictEqual(locator.getPath(), undefined);
  });

  test('a configured path whose version cannot be read is an error', async () => {
    const { exec } = fakeExec({});
    const locator = new RunnerLocator(() => 'C:/nope/al-runner.exe', exec);
    await assert.rejects(locator.locate(), /C:\/nope\/al-runner\.exe/);
  });

  test('a configured path only a shell can resolve is refused: serve is started without a shell', async () => {
    // node answers --version with a number above the minimum, so a shell lookup would pass.
    process.env.ALCHEMIST_TEST_BIN = path.dirname(process.execPath);
    const node = path.basename(process.execPath);
    const configured = process.platform === 'win32' ? `%ALCHEMIST_TEST_BIN%\\${node}` : `$ALCHEMIST_TEST_BIN/${node}`;
    try {
      await assert.rejects(new RunnerLocator(() => configured).locate(), /Could not read the version/);
    } finally {
      delete process.env.ALCHEMIST_TEST_BIN;
    }
  });

  test('the real launcher reads the version of a file given by its path', async () => {
    // node's version is below nothing: the locator accepts it, which shows the file ran.
    const locator = new RunnerLocator(() => process.execPath);
    assert.strictEqual(await locator.locate(), process.execPath);
    assert.strictEqual(`v${locator.getVersion()}`, process.version);
  });

  test('a .cmd file, which starts only through a shell, is skipped on PATH and refused as the configured path', async function () {
    if (process.platform !== 'win32') { this.skip(); }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alchemist-cmd-'));
    const cmd = path.join(dir, 'al-runner.cmd');
    fs.writeFileSync(cmd, '@echo al-runner 3.0.0\r\n');
    try {
      // node stands in for the v3 binary behind the wrapper.
      assert.strictEqual(await new RunnerLocator(() => '', undefined, () => [cmd, process.execPath]).locate(), process.execPath);
      await assert.rejects(new RunnerLocator(() => cmd).locate(), /Could not read the version of the configured AL Runner/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('PATH: the first v3 wins even when a v2 copy comes first', async () => {
    const { exec } = fakeExec({ 'C:/dotnet/tools/al-runner.exe': V2, 'C:/local/bin/al-runner.exe': V3 });
    const locator = new RunnerLocator(() => '', exec, () => ['C:/dotnet/tools/al-runner.exe', 'C:/local/bin/al-runner.exe']);
    assert.strictEqual(await locator.locate(), 'C:/local/bin/al-runner.exe');
  });

  test('PATH with only v2 is an error that says v2 was found', async () => {
    const { exec } = fakeExec({ 'C:/dotnet/tools/al-runner.exe': V2 });
    const locator = new RunnerLocator(() => '', exec, () => ['C:/dotnet/tools/al-runner.exe']);
    await assert.rejects(locator.locate(), /2\.12\.0.*alchemist\.alRunnerPath/s);
  });

  test('nothing on PATH is an error that points at the setting', async () => {
    const { exec } = fakeExec({});
    const locator = new RunnerLocator(() => '', exec, () => []);
    await assert.rejects(locator.locate(), /not found.*alchemist\.alRunnerPath/s);
  });
});
