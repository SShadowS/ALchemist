import * as assert from 'assert';
import { compareSemver, parseRunnerVersion, RunnerLocator, MIN_AL_RUNNER_VERSION, NEWEST_TESTED_AL_RUNNER_VERSION, untestedNote } from '../../src/runner/runnerLocator';

const V3 = 'al-runner 3.0.0-alpha.17 (c74b8974d)\n';
const EDGE = 'al-runner 3.0.0-alpha.17+edge.20261210 (c45721d7d)\n';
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
  test('minimum is the alpha ALchemist was verified against', () => {
    assert.strictEqual(MIN_AL_RUNNER_VERSION, '3.0.0-alpha.17');
  });

  test('an older alpha is too old, a newer alpha and the release are not', () => {
    assert.ok(compareSemver('3.0.0-alpha.9', MIN_AL_RUNNER_VERSION) < 0, 'alpha.9 < alpha.17: numeric, not lexical');
    assert.ok(compareSemver('3.0.0-alpha.16', MIN_AL_RUNNER_VERSION) < 0);
    assert.ok(compareSemver('3.0.0-alpha.18', MIN_AL_RUNNER_VERSION) > 0);
    assert.ok(compareSemver('3.0.0-beta.1', MIN_AL_RUNNER_VERSION) > 0);
    assert.ok(compareSemver('3.0.0', MIN_AL_RUNNER_VERSION) > 0);
    assert.ok(compareSemver('3.0.1-alpha.1', MIN_AL_RUNNER_VERSION) > 0);
    assert.ok(compareSemver('2.12.0', MIN_AL_RUNNER_VERSION) < 0);
  });

  test('a runner newer than the newest tested one gets a note that names both versions', () => {
    assert.strictEqual(untestedNote(NEWEST_TESTED_AL_RUNNER_VERSION), undefined);
    assert.strictEqual(untestedNote(undefined), undefined);
    const note = untestedNote('3.0.0-alpha.18');
    assert.ok(note?.includes('3.0.0-alpha.18') && note.includes(NEWEST_TESTED_AL_RUNNER_VERSION), note);
    assert.ok(untestedNote('3.0.0'));
  });

  test('an edge build reads as its base version: its features are found by `capabilities`, not by version', () => {
    assert.strictEqual(parseRunnerVersion(EDGE), '3.0.0-alpha.17');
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
    assert.strictEqual(parseRunnerVersion(V3), '3.0.0-alpha.17');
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
    assert.strictEqual(locator.getVersion(), '3.0.0-alpha.17');
  });

  test('the version is that of the runner found on PATH, not of a skipped v2', async () => {
    const { exec } = fakeExec(['C:/old/al-runner.exe', 'C:/new/al-runner.exe'], { 'C:/old/al-runner.exe': V2, 'C:/new/al-runner.exe': 'al-runner 3.0.0-alpha.18\n' });
    const locator = new RunnerLocator(() => '', exec);
    await locator.locate();
    assert.strictEqual(locator.getVersion(), '3.0.0-alpha.18');
  });

  test('a configured 3.0.0-alpha.16 is refused', async () => {
    const { exec } = fakeExec([], { 'C:/a16/al-runner.exe': 'al-runner 3.0.0-alpha.16 (ac03f7325)\n' });
    const locator = new RunnerLocator(() => 'C:/a16/al-runner.exe', exec);
    await assert.rejects(locator.locate(), /3\.0\.0-alpha\.16.*3\.0\.0-alpha\.17 or newer/s);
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
