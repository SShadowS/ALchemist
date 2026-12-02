import * as assert from 'assert';
import * as sinon from 'sinon';
import { ServerExecutionEngine } from '../../src/execution/serverExecutionEngine';

suite('ServerExecutionEngine', () => {
  test('runTests sends runtests command with sourcePaths', async () => {
    const sendStub = sinon.stub().resolves({ tests: [], messages: [], capturedValues: [], iterations: [], exitCode: 0 });
    const fakeProcess: any = { send: sendStub, dispose: sinon.stub().resolves(), isHealthy: () => true };
    const eng = new ServerExecutionEngine(fakeProcess);
    await eng.runTests({ sourcePaths: ['/a', '/b'], captureValues: true });
    sinon.assert.calledOnce(sendStub);
    const payload = sendStub.firstCall.args[0];
    assert.strictEqual(payload.command, 'runtests');
    assert.deepStrictEqual(payload.sourcePaths, ['/a', '/b']);
    assert.strictEqual(payload.captureValues, true);
  });

  test('executeScratch with inlineCode sends execute command + code', async () => {
    const sendStub = sinon.stub().resolves({ tests: [], messages: [], capturedValues: [], iterations: [], exitCode: 0 });
    const fakeProcess: any = { send: sendStub, dispose: sinon.stub().resolves(), isHealthy: () => true };
    const eng = new ServerExecutionEngine(fakeProcess);
    await eng.executeScratch({ inlineCode: 'codeunit 1 X{}', captureValues: true });
    const payload = sendStub.firstCall.args[0];
    assert.strictEqual(payload.command, 'execute');
    assert.strictEqual(payload.code, 'codeunit 1 X{}');
  });

  test('executeScratch with sourcePaths sends execute command + sourcePaths', async () => {
    const sendStub = sinon.stub().resolves({ tests: [], messages: [], capturedValues: [], iterations: [], exitCode: 0 });
    const fakeProcess: any = { send: sendStub, dispose: sinon.stub().resolves(), isHealthy: () => true };
    const eng = new ServerExecutionEngine(fakeProcess);
    await eng.executeScratch({ sourcePaths: ['/main', '/scratch'], captureValues: true });
    const payload = sendStub.firstCall.args[0];
    assert.strictEqual(payload.command, 'execute');
    assert.deepStrictEqual(payload.sourcePaths, ['/main', '/scratch']);
  });

  test('server "error" response surfaces as ExecutionResult success=false', async () => {
    const sendStub = sinon.stub().resolves({ error: 'Unknown command: foo' });
    const fakeProcess: any = { send: sendStub, dispose: sinon.stub().resolves(), isHealthy: () => true };
    const eng = new ServerExecutionEngine(fakeProcess);
    const result = await eng.runTests({ sourcePaths: ['/a'] });
    assert.strictEqual(result.exitCode, 1);
    assert.ok(result.stderrOutput.some(line => line.includes('Unknown command')));
  });

  test('dispose() forwards to underlying process', async () => {
    const disposeStub = sinon.stub().resolves();
    const fakeProcess: any = { send: sinon.stub(), dispose: disposeStub, isHealthy: () => true };
    const eng = new ServerExecutionEngine(fakeProcess);
    await eng.dispose();
    sinon.assert.calledOnce(disposeStub);
  });

  test('runTests forwards iterationTracking flag to runner payload', async () => {
    const sendStub = sinon.stub().resolves({ tests: [], messages: [], capturedValues: [], iterations: [], exitCode: 0 });
    const fakeProcess: any = { send: sendStub, dispose: sinon.stub().resolves(), isHealthy: () => true };
    const eng = new ServerExecutionEngine(fakeProcess);
    await eng.runTests({ sourcePaths: ['/a'], iterationTracking: true });
    const payload = sendStub.firstCall.args[0];
    assert.strictEqual(payload.iterationTracking, true,
      'iterationTracking flag must be forwarded so the runner enables IterationTracker');
  });

  test('executeScratch adapts an UPSTREAM iterations response (tests[].loops + tagged series)', async () => {
    const response = {
      exitCode: 0,
      tests: [{
        name: 'X.OnRun', status: 'pass',
        loops: [{ id: 0, scope: 'OnRun', file: 'src/X.al', line: 9, endLine: 12, iterationCount: 2,
                  closedBy: 'exit', iterations: [
                    { index: 1, statements: [2], lines: [10] },
                    { index: 2, statements: [2], lines: [10] }] }],
        capturedValues: [
          { scopeName: 'OnRun', variableName: 'i', value: 1, statementId: 1, loop: 0, iteration: 1 },
          { scopeName: 'OnRun', variableName: 'i', value: 2, statementId: 3, loop: 0, iteration: 2 },
        ],
        unresolvedScopes: [],
      }],
      messages: [{ text: 'M1', loop: 0, iteration: 1 }],
    };
    const sendStub = sinon.stub().resolves(response);
    const fakeProcess: any = { send: sendStub, dispose: sinon.stub().resolves(), isHealthy: () => true };
    const eng = new ServerExecutionEngine(fakeProcess);
    const result = await eng.executeScratch({ inlineCode: 'x', captureValues: true, iterationTracking: true });

    assert.strictEqual(result.iterations.length, 1);
    assert.strictEqual(result.iterations[0].loopId, '0');
    assert.strictEqual(result.iterations[0].steps.length, 2);
    assert.strictEqual(result.iterations[0].steps[0].capturedValues[0].value, '1');
    assert.deepStrictEqual(result.iterations[0].steps[0].messages, ['M1']);
    // aggregate legacy projection is rebuilt for show-all consumers
    assert.strictEqual(result.capturedValues.length, 2);
    assert.deepStrictEqual(result.messages, ['M1']);
  });

  test('executeScratch takes no loops from top-level iterations: v3 never sends them', async () => {
    const response = {
      exitCode: 0,
      tests: [{ name: 'X.OnRun', status: 'pass' }],
      iterations: [{ loopId: 'L0', sourceFile: 'src/X.al', loopLine: 1, loopEndLine: 1,
                     parentLoopId: null, parentIteration: null, iterationCount: 1,
                     steps: [{ iteration: 1, capturedValues: [{ variableName: 'i', value: '1' }], messages: [], linesExecuted: [1] }] }],
      capturedValues: [{ scopeName: 'OnRun', variableName: 'i', value: '1', statementId: 0 }],
      messages: ['M'],
    };
    const sendStub = sinon.stub().resolves(response);
    const fakeProcess: any = { send: sendStub, dispose: sinon.stub().resolves(), isHealthy: () => true };
    const eng = new ServerExecutionEngine(fakeProcess);
    const result = await eng.executeScratch({ inlineCode: 'x', captureValues: true, iterationTracking: true });
    assert.deepStrictEqual(result.iterations, []);
    assert.deepStrictEqual(result.messages, ['M']);
    assert.strictEqual(result.capturedValues.length, 1);
  });
});

suite('ServerExecutionEngine: selection, affected runs, stop', () => {
  const summary = (extra: object = {}) => ({ type: 'summary', passed: 0, failed: 0, errors: 0, total: 0, exitCode: 0, protocolVersion: 2, ...extra });
  const engineWith = (send: sinon.SinonStub, cancel = sinon.stub().resolves()) =>
    ({ eng: new ServerExecutionEngine({ send, cancel, dispose: sinon.stub().resolves() }), cancel });

  test('a selection is sent as excludeTestsExact and runSelectedOnly', async () => {
    const send = sinon.stub().resolves(summary());
    await engineWith(send).eng.runTests({ sourcePaths: ['/a'], excludeTestsExact: ['Codeunit1.B'], runSelectedOnly: true });
    const payload = send.firstCall.args[0];
    assert.deepStrictEqual(payload.excludeTestsExact, ['Codeunit1.B']);
    assert.strictEqual(payload.runSelectedOnly, true);
    assert.ok(!('affectedOnly' in payload));
  });

  test('no selection sends none of the selection fields: v3 refuses unknown and conflicting ones', async () => {
    const send = sinon.stub().resolves(summary());
    await engineWith(send).eng.runTests({ sourcePaths: ['/a'] });
    const payload = send.firstCall.args[0];
    for (const k of ['excludeTestsExact', 'runSelectedOnly', 'affectedOnly']) { assert.ok(!(k in payload), k); }
  });

  test('affectedOnly is sent and the summary selection is read', async () => {
    const send = sinon.stub().resolves(summary({
      exitCode: 1,
      selection: { mode: 'affected', ran: 0, skipped: 4, skippedFailing: 2, changedObjects: [], forcedFull: false, reason: null },
    }));
    const result = await engineWith(send).eng.runTests({ sourcePaths: ['/a'], affectedOnly: true });
    assert.strictEqual(send.firstCall.args[0].affectedOnly, true);
    assert.deepStrictEqual(result.summary!.affected, { ran: 0, skipped: 4, skippedFailing: 2 });
  });

  test('a summary without selection has no affected counts', async () => {
    const result = await engineWith(sinon.stub().resolves(summary())).eng.runTests({ sourcePaths: ['/a'] });
    assert.strictEqual(result.summary!.affected, undefined);
  });

  test('stop with nothing running is true and sends no cancel', async () => {
    const { eng, cancel } = engineWith(sinon.stub().resolves(summary()));
    assert.strictEqual(await eng.stop(50), true);
    sinon.assert.notCalled(cancel);
  });

  test('stop cancels and is true when the run ends within the grace time', async () => {
    let finish!: (v: object) => void;
    const send = sinon.stub().returns(new Promise(r => { finish = r; }));
    const { eng, cancel } = engineWith(send);
    const run = eng.runTests({ sourcePaths: ['/a'] });
    cancel.callsFake(async () => { finish(summary({ cancelled: true, exitCode: 130 })); });
    assert.strictEqual(await eng.stop(1000), true);
    sinon.assert.calledOnce(cancel);
    assert.strictEqual((await run).cancelled, true);
  });

  test('stop is false when the run does not end in time', async () => {
    const send = sinon.stub().returns(new Promise(() => { /* never */ }));
    const { eng } = engineWith(send);
    void eng.runTests({ sourcePaths: ['/a'] });
    assert.strictEqual(await eng.stop(20), false);
  });

  test('a scratch run counts as running too', async () => {
    const send = sinon.stub().returns(new Promise(() => { /* never */ }));
    const { eng } = engineWith(send);
    void eng.executeScratch({ sourcePaths: ['/a'] });
    assert.strictEqual(await eng.stop(20), false);
  });
});
