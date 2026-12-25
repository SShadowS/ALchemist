import * as assert from 'assert';
import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { downloadRunner, releaseAsset, RunnerAsset, runnerDir, tarCommand } from '../../src/runner/runnerDownload';
import { RunnerOffer } from '../../src/runner/runnerOffer';
import { NEWEST_TESTED_AL_RUNNER_VERSION, searchPath, runnersOnPath } from '../../src/runner/runnerLocator';

const EXE = process.platform === 'win32' ? 'al-runner.exe' : 'al-runner';

suite('releaseAsset', () => {
  test('one file per platform the runner is built for, in the newest tested version', () => {
    const names = [['win32', 'x64'], ['linux', 'x64'], ['linux', 'arm64'], ['darwin', 'arm64']]
      .map(([platform, arch]) => releaseAsset(platform, arch)!.url.split('/').pop());
    const v = NEWEST_TESTED_AL_RUNNER_VERSION;
    assert.deepStrictEqual(names, [
      `al-runner-${v}-x86_64-pc-windows-msvc.zip`,
      `al-runner-${v}-x86_64-unknown-linux-musl.tar.xz`,
      `al-runner-${v}-aarch64-unknown-linux-musl.tar.xz`,
      `al-runner-${v}-aarch64-apple-darwin.tar.xz`,
    ]);
  });

  test('every file comes from the runner repository over https and has a checksum of its own', () => {
    const assets = [['win32', 'x64'], ['linux', 'x64'], ['linux', 'arm64'], ['darwin', 'arm64']].map(([p, a]) => releaseAsset(p, a)!);
    for (const a of assets) {
      assert.ok(a.url.startsWith(`https://github.com/aldevtools/BusinessCentral.AL.Runner/releases/download/v${NEWEST_TESTED_AL_RUNNER_VERSION}/`), a.url);
      assert.match(a.sha256, /^[0-9a-f]{64}$/);
    }
    assert.strictEqual(new Set(assets.map(a => a.sha256)).size, 4);
  });

  test('no file for a platform without a build', () => {
    assert.strictEqual(releaseAsset('darwin', 'x64'), undefined);
    assert.strictEqual(releaseAsset('win32', 'ia32'), undefined);
    assert.strictEqual(releaseAsset('freebsd', 'x64'), undefined);
  });
});

suite('downloadRunner', () => {
  let root: string;
  let server: http.Server;
  let archive: Buffer;
  let respond: (res: http.ServerResponse) => void;
  let asset: RunnerAsset;

  setup(async () => {
    // A folder with a space and a letter outside ASCII, as a user name can give.
    root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alchemist-dl-')), 'Jø user');
    const src = fs.mkdtempSync(path.join(os.tmpdir(), 'alchemist-src-'));
    fs.writeFileSync(path.join(src, EXE), 'the runner');
    cp.execFileSync(tarCommand(), ['-cf', 'a.tar', EXE], { cwd: src });
    archive = fs.readFileSync(path.join(src, 'a.tar'));
    fs.rmSync(src, { recursive: true, force: true });
    respond = res => { res.writeHead(200, { 'content-length': archive.length }); res.end(archive); };
    server = http.createServer((req, res) => {
      // As GitHub does: the release link redirects to the file.
      if (req.url === '/release') { res.writeHead(302, { location: '/file' }); res.end(); return; }
      respond(res);
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    asset = {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/release`,
      sha256: crypto.createHash('sha256').update(archive).digest('hex'), megabytes: 1,
    };
  });
  teardown(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(path.dirname(root), { recursive: true, force: true });
  });
  const left = () => fs.existsSync(root) ? fs.readdirSync(root) : [];

  test('the runner ends in the folder of its version, and nothing else is left', async () => {
    const seen: number[] = [];
    const file = await downloadRunner(root, asset, new AbortController().signal, p => seen.push(p));
    assert.strictEqual(file, path.join(runnerDir(root), EXE));
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'the runner');
    assert.deepStrictEqual(left(), [NEWEST_TESTED_AL_RUNNER_VERSION]);
    assert.strictEqual(seen[seen.length - 1], 100);
  });

  test('the locator search finds the downloaded runner', async () => {
    const file = await downloadRunner(root, asset, new AbortController().signal);
    assert.ok(runnersOnPath(searchPath(runnerDir(root)), [path.extname(EXE)]).includes(file));
  });

  test('the downloaded runner goes before one on PATH', async () => {
    const file = await downloadRunner(root, asset, new AbortController().signal);
    const other = path.join(root, 'on-path');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, EXE), 'dotnet tool');
    const saved = process.env.PATH;
    process.env.PATH = other;
    try {
      assert.deepStrictEqual(
        runnersOnPath(searchPath(runnerDir(root)), [path.extname(EXE)]).slice(0, 2), [file, path.join(other, EXE)]);
    } finally {
      process.env.PATH = saved;
    }
  });

  test('a file with another checksum is refused and not kept', async () => {
    await assert.rejects(
      downloadRunner(root, { ...asset, sha256: '0'.repeat(64) }, new AbortController().signal), /checksum/);
    assert.deepStrictEqual(left(), []);
  });

  test('an answer that is not the file gives its status', async () => {
    respond = res => { res.writeHead(404); res.end('no'); };
    await assert.rejects(downloadRunner(root, asset, new AbortController().signal), /404/);
    assert.deepStrictEqual(left(), []);
  });

  test('a cancel in the middle of the download stops it and leaves nothing', async () => {
    const abort = new AbortController();
    respond = res => { res.writeHead(200, { 'content-length': archive.length }); res.write(archive.subarray(0, 100)); };
    await assert.rejects(downloadRunner(root, asset, abort.signal, () => abort.abort()));
    assert.deepStrictEqual(left(), []);
  });

  test('a connection that ends too early is an error', async () => {
    respond = res => { res.writeHead(200, { 'content-length': archive.length }); res.write(archive.subarray(0, 100), () => res.destroy()); };
    await assert.rejects(downloadRunner(root, asset, new AbortController().signal));
    assert.deepStrictEqual(left(), []);
  });

  test('a download that another window finished first is used', async () => {
    fs.mkdirSync(runnerDir(root), { recursive: true });
    fs.writeFileSync(path.join(runnerDir(root), EXE), 'the other window');
    const file = await downloadRunner(root, asset, new AbortController().signal);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'the other window');
  });

  test('the runner of an older version is removed', async () => {
    fs.mkdirSync(path.join(root, '3.0.0-alpha.1'), { recursive: true });
    await downloadRunner(root, asset, new AbortController().signal);
    assert.deepStrictEqual(left(), [NEWEST_TESTED_AL_RUNNER_VERSION]);
  });
});

suite('RunnerOffer', () => {
  let warn: sinon.SinonStub, error: sinon.SinonStub, info: sinon.SinonStub;
  const asset: RunnerAsset = { url: 'https://example.invalid/x', sha256: '', megabytes: 18 };
  const w = vscode.window as any;
  let saved: Record<string, unknown>;

  setup(() => {
    saved = { warn: w.showWarningMessage, error: w.showErrorMessage, info: w.showInformationMessage, progress: w.withProgress };
    warn = sinon.stub().resolves(undefined); error = sinon.stub().resolves(undefined); info = sinon.stub().resolves(undefined);
    Object.assign(w, {
      showWarningMessage: warn, showErrorMessage: error, showInformationMessage: info,
      withProgress: (_o: unknown, task: any) => task({ report: () => {} }, { onCancellationRequested: () => ({ dispose() {} }) }),
    });
  });
  teardown(() => {
    Object.assign(w, { showWarningMessage: saved.warn, showErrorMessage: saved.error, showInformationMessage: saved.info, withProgress: saved.progress });  });

  function make(over: Partial<ConstructorParameters<typeof RunnerOffer>[0]> = {}) {
    const calls: string[] = [];
    const offer = new RunnerOffer({
      asset, configuredPath: () => '',
      download: async () => { calls.push('download'); },
      find: async () => { calls.push('find'); return true; },
      openGuide: () => { calls.push('guide'); },
      ...over,
    });
    return { offer, calls };
  }

  test('the toast names both downloads, and nothing is fetched until the button is clicked', async () => {
    const { offer, calls } = make();
    await offer.show('not found');
    const [text, ...buttons] = warn.firstCall.args;
    assert.match(text, /18 MB/);
    assert.match(text, /520 MB/);
    assert.deepStrictEqual(buttons, ['Download', 'Open Install Guide']);
    assert.deepStrictEqual(calls, []);
  });

  test('Download fetches the runner, looks it up and says it is ready', async () => {
    warn.resolves('Download');
    const { offer, calls } = make();
    await offer.show('not found');
    assert.deepStrictEqual(calls, ['download', 'find']);
    assert.match(info.firstCall.args[0], /ready/);
  });

  test('not found after the download: no word that it is ready', async () => {
    const { offer } = make({ find: async () => false });
    await offer.download();
    assert.ok(info.notCalled);
  });

  test('Open Install Guide opens it', async () => {
    warn.resolves('Open Install Guide');
    const { offer, calls } = make();
    await offer.show('not found');
    assert.deepStrictEqual(calls, ['guide']);
  });

  test('asks again while an unanswered toast is hidden under the bell, but not while a download is on', async () => {
    let answer!: (v?: string) => void;
    warn.onFirstCall().returns(new Promise(() => {}));
    warn.onSecondCall().returns(new Promise(r => { answer = r; }));
    const { offer } = make({ download: () => new Promise(() => {}) });
    void offer.show('a');
    void offer.show('a');
    assert.strictEqual(warn.callCount, 2);
    answer('Download');
    await new Promise(r => setImmediate(r));
    void offer.show('a');
    assert.strictEqual(warn.callCount, 2);
  });

  test('two clicks start one download', async () => {
    let done!: () => void;
    const { offer, calls } = make({ download: () => { calls.push('download'); return new Promise<void>(r => { done = r; }); } });
    const a = offer.download(), b = offer.download();
    done();
    await Promise.all([a, b]);
    assert.deepStrictEqual(calls, ['download', 'find']);
  });

  test('a wrong alchemist.alRunnerPath, or a platform with no build: the reason, and no download', async () => {
    for (const over of [{ configuredPath: () => 'C:/x' }, { asset: undefined }]) {
      const { offer, calls } = make(over);
      warn.resetHistory(); error.resetHistory();
      await offer.show('the reason');
      await offer.download();
      assert.ok(warn.notCalled);
      assert.match(error.firstCall.args[0], /the reason/);
      assert.deepStrictEqual(calls, []);
    }
  });

  test('a failed download says why and can be tried again', async () => {
    error.onFirstCall().resolves('Try Again');
    let n = 0;
    const { offer, calls } = make({ download: async () => { if (++n === 1) { throw new Error('no network'); } } });
    await offer.download();
    assert.match(error.firstCall.args[0], /no network/);
    assert.strictEqual(n, 2);
    assert.deepStrictEqual(calls, ['find']);
  });

  test('a cancelled download says nothing', async () => {
    w.withProgress = (_o: unknown, task: any) => task({ report: () => {} }, { onCancellationRequested: (cb: () => void) => { cb(); return { dispose() {} }; } });
    const { offer, calls } = make({ download: async (signal) => { signal.throwIfAborted(); } });
    await offer.download();
    assert.ok(error.notCalled);
    assert.deepStrictEqual(calls, []);
  });
});
