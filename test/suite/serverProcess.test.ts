import * as assert from 'assert';
import { EventEmitter, Readable, Writable } from 'stream';
import * as sinon from 'sinon';
import { ServerProcess } from '../../src/execution/serverProcess';

class MockChildProcess extends EventEmitter {
  stdout = new Readable({ read() {} });
  stderr = new Readable({ read() {} });
  emitted: string[] = [];
  stdin: any;
  pid = 1234;
  killed = false;
  constructor() {
    super();
    const self = this;
    this.stdin = new Writable({
      write(chunk: any, _enc: any, cb: any) {
        self.emitted.push(chunk.toString());
        // The real server exits by itself after `shutdown`.
        if (chunk.toString().includes('"shutdown"')) { setImmediate(() => self.emit('exit', 0, null)); }
        cb();
      }
    });
  }
  kill(_sig?: NodeJS.Signals) { this.killed = true; this.emit('exit', 0, null); }
  pushStdout(line: string) { this.stdout.push(line + '\n'); }
}

suite('ServerProcess', () => {
  let proc: MockChildProcess;
  let spawner: any;

  setup(() => {
    proc = new MockChildProcess();
    spawner = sinon.stub().returns(proc as any);
  });

  test('lazy spawn — does not spawn until first request', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    assert.strictEqual(spawner.callCount, 0);
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"tests":[],"exitCode":0}'));
    await sp.send({ command: 'runtests', sourcePaths: ['/x'] });
    assert.strictEqual(spawner.callCount, 1);
    await sp.dispose();
  });

  test('a UTF-8 character split across two stdout chunks arrives whole', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    const line = Buffer.from('{"message":"før","exitCode":0}\n');
    const cut = line.indexOf(0xc3) + 1;
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => { proc.stdout.push(line.subarray(0, cut)); proc.stdout.push(line.subarray(cut)); });
    const res = await sp.send({ command: 'runtests', sourcePaths: ['/x'] });
    assert.strictEqual(res.message, 'før');
    await sp.dispose();
  });

  test('drains the runner\'s stderr, so a full pipe never blocks the runner', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"tests":[],"exitCode":0}'));
    await sp.send({ command: 'runtests', sourcePaths: ['/x'] });
    assert.strictEqual(proc.stderr.readableFlowing, true);
    await sp.dispose();
  });

  test('forwards explicit cwd option to the spawner (defensive opt-in)', async () => {
    // Plan E3 Group F: AL.Runner emits absolute paths regardless of cwd
    // (Path.GetFullPath, see Pipeline.cs upstream). The cwd option is no
    // longer needed for path correctness. We retain it as a defensive
    // opt-in for future diagnostic scenarios — this test pins that the
    // option still threads through to the spawner unchanged when set.
    const sp = new ServerProcess({
      runnerPath: 'al-runner',
      spawner,
      cwd: 'C:/some/explicit/cwd',
    });
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"tests":[],"exitCode":0}'));
    await sp.send({ command: 'runtests', sourcePaths: ['/x'] });
    assert.strictEqual(spawner.callCount, 1, 'spawner called once');
    assert.deepStrictEqual(
      spawner.firstCall.args[2],
      { cwd: 'C:/some/explicit/cwd' },
      'spawner must receive { cwd } as third argument when caller opts into it',
    );
    await sp.dispose();
  });

  test('omits cwd option when none provided (preserves legacy spawn signature)', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"tests":[],"exitCode":0}'));
    await sp.send({ command: 'runtests', sourcePaths: ['/x'] });
    const callArgs = spawner.firstCall.args;
    assert.strictEqual(
      callArgs[2],
      undefined,
      'when cwd is not provided, the third spawner arg must be undefined (don\'t coerce to {})',
    );
    await sp.dispose();
  });

  test('ready handshake awaits {"ready":true} before sending', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    const sendPromise = sp.send({ command: 'runtests', sourcePaths: ['/x'] });
    setTimeout(() => proc.pushStdout('{"ready":true}'), 30);
    setTimeout(() => proc.pushStdout('{"tests":[],"exitCode":0}'), 50);
    const res: any = await sendPromise;
    assert.strictEqual(res.exitCode, 0);
    assert.ok(proc.emitted.length === 1, 'one request written');
    await sp.dispose();
  });

  test('sequential FIFO ordering', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"id":1}'));
    setImmediate(() => proc.pushStdout('{"id":2}'));
    const a = sp.send({ command: 'runtests', sourcePaths: ['/a'] });
    const b = sp.send({ command: 'runtests', sourcePaths: ['/b'] });
    const [resA, resB]: any = await Promise.all([a, b]);
    assert.strictEqual(resA.id, 1);
    assert.strictEqual(resB.id, 2);
    await sp.dispose();
  });

  test('respawns once on process exit and retries in-flight request', async () => {
    let firstSpawn = true;
    const stubSpawner = sinon.stub().callsFake(() => {
      if (firstSpawn) {
        firstSpawn = false;
        return proc as any;
      }
      const proc2 = new MockChildProcess();
      setImmediate(() => proc2.pushStdout('{"ready":true}'));
      setImmediate(() => proc2.pushStdout('{"tests":[],"exitCode":0,"retried":true}'));
      return proc2 as any;
    });

    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner: stubSpawner });
    setImmediate(() => proc.emit('exit', 1, null));
    const result: any = await sp.send({ command: 'runtests', sourcePaths: ['/x'] });
    assert.strictEqual(result.retried, true);
    assert.strictEqual(stubSpawner.callCount, 2);
    await sp.dispose();
  });

  test('surfaces error if respawn also fails', async () => {
    const failingSpawner = sinon.stub()
      .onFirstCall().returns(proc as any)
      .onSecondCall().throws(new Error('spawn ENOENT'));
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner: failingSpawner });
    setImmediate(() => proc.emit('exit', 1, null));
    await assert.rejects(
      sp.send({ command: 'runtests', sourcePaths: ['/x'] }),
      /spawn ENOENT/,
    );
    await sp.dispose();
  });

  test('a runner that cannot be started rejects every waiting request, and is not started again for them', async () => {
    const sp = new ServerProcess({ runnerPath: 'nope', spawner });
    setImmediate(() => proc.emit('error', new Error('spawn nope ENOENT')));
    const a = sp.send({ command: 'capabilities' });
    const b = sp.send({ command: 'runtests', sourcePaths: ['/x'] });
    await assert.rejects(a, /ENOENT/);
    await assert.rejects(b, /ENOENT/);
    assert.strictEqual(spawner.callCount, 1);
    assert.strictEqual(sp.isHealthy(), false);
    await sp.dispose();
  });

  test('a runner that ends twice before it is ready rejects every waiting request with its exit code and stderr', async () => {
    const dying = sinon.stub().callsFake(() => {
      const p = new MockChildProcess();
      setImmediate(() => { p.stderr.push('no license\n'); setImmediate(() => p.emit('exit', 2, null)); });
      return p as any;
    });
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner: dying });
    const a = sp.send({ command: 'capabilities' });
    const b = sp.send({ command: 'runtests', sourcePaths: ['/x'] });
    await assert.rejects(a, /exit code 2[\s\S]*no license/);
    await assert.rejects(b, /exit code 2/);
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(dying.callCount, 2);
    // A later request tries once more, and no more.
    await assert.rejects(sp.send({ command: 'capabilities' }), /exit code 2/);
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(dying.callCount, 3);
    await sp.dispose();
  });

  test('a runner that ended once before it was ready starts with a full count again once it was ready', async () => {
    const procs: MockChildProcess[] = [];
    const flaky = sinon.stub().callsFake(() => {
      const p = new MockChildProcess();
      procs.push(p);
      // The first and the third end at once; the second gets ready and answers.
      if (procs.length === 1 || procs.length === 3) {
        setImmediate(() => p.emit('exit', 2, null));
      } else {
        setImmediate(() => p.pushStdout('{"ready":true}'));
        setImmediate(() => p.pushStdout(procs.length === 2 ? '{"capabilities":[],"type":"capabilities"}' : '{"tests":[],"type":"tests"}'));
      }
      return p as any;
    });
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner: flaky });
    await sp.send({ command: 'capabilities' });
    procs[1].emit('exit', 0, null);
    assert.deepStrictEqual(await sp.send({ command: 'listTests', sourcePaths: ['/a'] }), { tests: [], type: 'tests' });
    assert.strictEqual(flaky.callCount, 4);
    await sp.dispose();
  });

  test('cancel drops a run that waits behind another request: it never reaches the runner', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    proc.pushStdout('{"ready":true}');
    const list = sp.send({ command: 'listTests', sourcePaths: ['/a'] });
    const run = sp.send({ command: 'runtests', sourcePaths: ['/a'] });
    const scratch = sp.send({ command: 'execute', code: 'x' });
    const list2 = sp.send({ command: 'listTests', sourcePaths: ['/b'] });
    // Until listTests is on the wire.
    while (proc.emitted.length === 0) { await new Promise(r => setImmediate(r)); }
    await sp.cancel();
    await assert.rejects(run, /cancel/i);
    await assert.rejects(scratch, /cancel/i);
    proc.pushStdout('{"type":"ack","command":"cancel","noop":true}');
    proc.pushStdout('{"tests":[],"type":"tests"}');
    assert.deepStrictEqual(await list, { tests: [], type: 'tests' });
    // The next request on the wire is the second listing.
    while (proc.emitted.length < 3) { await new Promise(r => setImmediate(r)); }
    proc.pushStdout('{"tests":[1],"type":"tests"}');
    assert.deepStrictEqual(await list2, { tests: [1], type: 'tests' });
    assert.ok(!proc.emitted.some(l => l.includes('runtests') || l.includes('execute')), proc.emitted.join(''));
    await sp.dispose();
  });

  test('a `capabilities` answer line resolves the send', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"capabilities":["listTests"],"protocolVersion":2,"type":"capabilities"}'));
    const res: any = await sp.send({ command: 'capabilities' });
    assert.deepStrictEqual(res.capabilities, ['listTests']);
    await sp.dispose();
  });

  test('a `tests` answer line (listTests) resolves the send', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"tests":[],"type":"tests"}'));
    const res: any = await sp.send({ command: 'listTests', sourcePaths: ['/a'] });
    assert.deepStrictEqual(res, { tests: [], type: 'tests' });
    await sp.dispose();
  });

  test('capabilities() gives the names as a set and asks only once', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"capabilities":["listTests","testsExact"],"type":"capabilities"}'));
    const caps = await sp.capabilities();
    assert.deepStrictEqual([...caps], ['listTests', 'testsExact']);
    assert.strictEqual(await sp.capabilities(), caps);
    assert.deepStrictEqual(proc.emitted, ['{"command":"capabilities"}\n']);
    await sp.dispose();
  });

  test('capabilities() is empty when the runner does not know the command', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"error":"unknown command `capabilities`"}'));
    assert.strictEqual((await sp.capabilities()).size, 0);
    await sp.dispose();
  });

  test('capabilities() is empty when the answer has no array', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"type":"capabilities","capabilities":"listTests"}'));
    assert.strictEqual((await sp.capabilities()).size, 0);
    await sp.dispose();
  });

  test('capabilities() is empty when the request fails, and the next call asks again', async () => {
    const proc3 = new MockChildProcess();
    const failingSpawner = sinon.stub()
      .onFirstCall().returns(proc as any)
      .onSecondCall().throws(new Error('spawn ENOENT'))
      .onThirdCall().returns(proc3 as any);
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner: failingSpawner });
    setImmediate(() => proc.emit('exit', 1, null));
    assert.strictEqual((await sp.capabilities()).size, 0);
    setImmediate(() => proc3.pushStdout('{"ready":true}'));
    setImmediate(() => proc3.pushStdout('{"capabilities":["listTests"],"type":"capabilities"}'));
    assert.deepStrictEqual([...await sp.capabilities()], ['listTests']);
    assert.deepStrictEqual(proc3.emitted, ['{"command":"capabilities"}\n']);
    await sp.dispose();
  });

  test('graceful shutdown sends shutdown command and waits for exit', async () => {
    const sp = new ServerProcess({ runnerPath: 'al-runner', spawner });
    setImmediate(() => proc.pushStdout('{"ready":true}'));
    setImmediate(() => proc.pushStdout('{"tests":[],"exitCode":0}'));
    await sp.send({ command: 'runtests', sourcePaths: ['/x'] });

    setTimeout(() => proc.emit('exit', 0, null), 50);
    await sp.dispose();
    const lastReq = proc.emitted[proc.emitted.length - 1].trim();
    assert.ok(lastReq.includes('"command":"shutdown"'), `expected shutdown message, got: ${lastReq}`);
  });
});
