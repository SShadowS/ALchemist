import * as assert from 'assert';
import { compareSemver, parseRunnerVersion, RunnerLocator, MIN_AL_RUNNER_VERSION } from '../../src/runner/runnerLocator';

const V3 = 'al-runner 3.0.0-alpha.16 (ac03f7325)\n';
const V2 = 'al-runner v2.12.0\n';

/** A fake shell: `where`/`which` lists `onPath`; `"<path>" --version` answers from `versions`. */
function fakeExec(onPath: string[], versions: Record<string, string>) {
  const calls: string[] = [];
  const exec = async (cmd: string): Promise<string> => {
    calls.push(cmd);
    if (/^(where|which) /.test(cmd)) { return onPath.join('\r\n'); }
    const m = cmd.match(/^"(.+)" --version$/);
    return m ? (versions[m[1]] ?? '') : '';
  };
  return { exec, calls };
}

suite('AL Runner version gate', () => {
  test('minimum is 3.0.0 — the Rust runner; v2 is not supported', () => {
    assert.strictEqual(MIN_AL_RUNNER_VERSION, '3.0.0');
  });

  test('compareSemver orders by major, then minor, then patch', () => {
    assert.ok(compareSemver('2.12.0', '3.0.0') < 0);
    assert.ok(compareSemver('3.0.0', '3.0.0') === 0);
    assert.ok(compareSemver('10.0.0', '9.9.9') > 0, 'numeric compare, not lexical');
  });

  test('compareSemver ignores a pre-release suffix, so every 3.0.0 alpha passes', () => {
    assert.strictEqual(compareSemver('3.0.0-alpha.16', '3.0.0'), 0);
  });

  test('compareSemver zero-pads a short version instead of producing NaN', () => {
    assert.strictEqual(compareSemver('3.0', '3.0.0'), 0);
    assert.ok(compareSemver('2', '2.0.1') < 0);
  });

  test('parseRunnerVersion reads v3 and v2 output', () => {
    assert.strictEqual(parseRunnerVersion(V3), '3.0.0-alpha.16');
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
    const { exec, calls } = fakeExec(['C:/path/al-runner.exe'], { 'C:/mine/al-runner.exe': V3 });
    const locator = new RunnerLocator(() => 'C:/mine/al-runner.exe', exec);
    assert.strictEqual(await locator.locate(), 'C:/mine/al-runner.exe');
    assert.ok(!calls.some(c => /^(where|which) /.test(c)));
    assert.strictEqual(locator.getPath(), 'C:/mine/al-runner.exe');
  });

  test('a configured v2 path is an error that names the version found', async () => {
    const { exec } = fakeExec([], { 'C:/old/al-runner.exe': V2 });
    const locator = new RunnerLocator(() => 'C:/old/al-runner.exe', exec);
    await assert.rejects(locator.locate(), /C:\/old\/al-runner\.exe.*2\.12\.0.*3\.0\.0/s);
    assert.strictEqual(locator.getPath(), undefined);
  });

  test('a configured path whose version cannot be read is an error', async () => {
    const { exec } = fakeExec([], {});
    const locator = new RunnerLocator(() => 'C:/nope/al-runner.exe', exec);
    await assert.rejects(locator.locate(), /C:\/nope\/al-runner\.exe/);
  });

  test('PATH: the first v3 wins even when a v2 copy comes first', async () => {
    const { exec } = fakeExec(
      ['C:/dotnet/tools/al-runner.exe', 'C:/local/bin/al-runner.exe'],
      { 'C:/dotnet/tools/al-runner.exe': V2, 'C:/local/bin/al-runner.exe': V3 },
    );
    const locator = new RunnerLocator(() => '', exec);
    assert.strictEqual(await locator.locate(), 'C:/local/bin/al-runner.exe');
  });

  test('PATH with only v2 is an error that says v2 was found', async () => {
    const { exec } = fakeExec(['C:/dotnet/tools/al-runner.exe'], { 'C:/dotnet/tools/al-runner.exe': V2 });
    const locator = new RunnerLocator(() => '', exec);
    await assert.rejects(locator.locate(), /2\.12\.0.*alchemist\.alRunnerPath/s);
  });

  test('nothing on PATH is an error that points at the setting', async () => {
    const { exec } = fakeExec([], {});
    const locator = new RunnerLocator(() => '', exec);
    await assert.rejects(locator.locate(), /not found.*alchemist\.alRunnerPath/s);
  });
});
