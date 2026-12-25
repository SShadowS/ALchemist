import * as assert from 'assert';
import * as path from 'path';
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

  test('stopAfterFirstFailure and testTimeoutSecs are sent on runtests only when set, and never on execute', async () => {
    const sendStub = sinon.stub().resolves({ type: 'summary', passed: 0, failed: 0, errors: 0, total: 0, exitCode: 0, protocolVersion: 2 });
    const fakeProcess: any = { send: sendStub, dispose: sinon.stub().resolves(), isHealthy: () => true };
    const eng = new ServerExecutionEngine(fakeProcess);
    await eng.runTests({ sourcePaths: ['/a'], stopAfterFirstFailure: true, testTimeoutSecs: 60 });
    assert.strictEqual(sendStub.lastCall.args[0].stopAfterFirstFailure, true);
    assert.strictEqual(sendStub.lastCall.args[0].testTimeoutSecs, 60);
    for (const req of [{}, { stopAfterFirstFailure: false, testTimeoutSecs: 0 }]) {
      await eng.runTests({ sourcePaths: ['/a'], ...req });
      assert.ok(!('stopAfterFirstFailure' in sendStub.lastCall.args[0]), JSON.stringify(req));
      assert.ok(!('testTimeoutSecs' in sendStub.lastCall.args[0]), JSON.stringify(req));
    }
    await eng.executeScratch({ inlineCode: 'x', stopAfterFirstFailure: true, testTimeoutSecs: 60 } as any);
    assert.ok(!('stopAfterFirstFailure' in sendStub.lastCall.args[0]));
    assert.ok(!('testTimeoutSecs' in sendStub.lastCall.args[0]));
  });

  test('the seed of the summary is on the result; absent or not a whole number gives no key', async () => {
    const summary = { type: 'summary', passed: 0, failed: 0, errors: 0, total: 0, exitCode: 0 };
    const run = async (extra: object) => {
      const fakeProcess: any = { send: sinon.stub().resolves({ ...summary, ...extra }), dispose: sinon.stub().resolves() };
      return new ServerExecutionEngine(fakeProcess).runTests({ sourcePaths: ['/a'] });
    };
    assert.strictEqual((await run({ seed: 42, seedSource: 'random' })).seed, 42);
    assert.strictEqual((await run({ seed: 0 })).seed, 0);
    for (const extra of [{}, { seed: '42' }, { seed: 1.5 }, { seed: null }]) {
      assert.ok(!('seed' in await run(extra)), JSON.stringify(extra));
    }
  });

  test('seed is sent on runtests only when the request has one, and never on execute', async () => {
    const sendStub = sinon.stub().resolves({ type: 'summary', passed: 0, failed: 0, errors: 0, total: 0, exitCode: 0 });
    const fakeProcess: any = { send: sendStub, dispose: sinon.stub().resolves(), isHealthy: () => true };
    const eng = new ServerExecutionEngine(fakeProcess);
    await eng.runTests({ sourcePaths: ['/a'], seed: 42 });
    assert.strictEqual(sendStub.lastCall.args[0].seed, 42);
    await eng.runTests({ sourcePaths: ['/a'], seed: 0 });
    assert.strictEqual(sendStub.lastCall.args[0].seed, 0);
    await eng.runTests({ sourcePaths: ['/a'] });
    assert.ok(!('seed' in sendStub.lastCall.args[0]));
    await eng.executeScratch({ inlineCode: 'x', seed: 42 } as any);
    assert.ok(!('seed' in sendStub.lastCall.args[0]));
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

  test('the timings of the summary land on the result, numbers only', async () => {
    const send = sinon.stub().resolves(summary({
      timings: { setupMs: 400, compileMs: 41200, engineMs: 250, baselineMs: 300, testsMs: 1900, coverageMs: 'x', otherMs: 5, resetMs: 7, workspaceCache: 'built', setupParts: { a: 1 } },
      wallSeconds: 43.9,
    }));
    const result = await engineWith(send).eng.runTests({ sourcePaths: ['/a'] });
    assert.deepStrictEqual(result.timings, {
      setupMs: 400, compileMs: 41200, engineMs: 250, baselineMs: 300, testsMs: 1900, wallMs: 43900, compile: 'built',
    });
  });

  test('cached wins over incremental, and incremental over the workspace cache text', async () => {
    const timings = { compileMs: 10, workspaceCache: 'built' };
    const run = async (extra: object) =>
      (await engineWith(sinon.stub().resolves(summary({ timings, ...extra }))).eng.runTests({ sourcePaths: ['/a'] })).timings;
    assert.deepStrictEqual(await run({ cached: true, incremental: true }), { compileMs: 10, compile: 'cached' });
    assert.deepStrictEqual(await run({ incremental: true }), { compileMs: 10, compile: 'incremental' });
    assert.deepStrictEqual(await run({}), { compileMs: 10, compile: 'built' });
  });

  test('a summary without timings gives no timings key', async () => {
    const result = await engineWith(sinon.stub().resolves(summary({ wallSeconds: 2, cached: true }))).eng.runTests({ sourcePaths: ['/a'] });
    assert.ok(!('timings' in result));
  });

  test('a selection is sent as excludeTestsExact and runSelectedOnly', async () => {
    const send = sinon.stub().resolves(summary());
    await engineWith(send).eng.runTests({ sourcePaths: ['/a'], excludeTestsExact: ['Codeunit1.B'], runSelectedOnly: true });
    const payload = send.firstCall.args[0];
    assert.deepStrictEqual(payload.excludeTestsExact, ['Codeunit1.B']);
    assert.strictEqual(payload.runSelectedOnly, true);
    assert.ok(!('affectedOnly' in payload));
  });

  test('with testsExact (AL Runner #10248) the selection is sent as testsExact, not the complement', async () => {
    const send = sinon.stub().resolves(summary());
    const eng = new ServerExecutionEngine({ send, dispose: sinon.stub().resolves(), capabilities: async () => new Set(['testsExact']) });
    await eng.runTests({ sourcePaths: ['/a'], testsExact: ['Codeunit1.A'], excludeTestsExact: ['Codeunit1.B'], runSelectedOnly: true });
    const payload = send.firstCall.args[0];
    assert.deepStrictEqual(payload.testsExact, ['Codeunit1.A']);
    assert.strictEqual(payload.runSelectedOnly, true);
    assert.ok(!('excludeTestsExact' in payload));
  });

  test('without testsExact the complement goes out as today', async () => {
    const send = sinon.stub().resolves(summary());
    await engineWith(send).eng.runTests({ sourcePaths: ['/a'], testsExact: ['Codeunit1.A'], excludeTestsExact: ['Codeunit1.B'], runSelectedOnly: true });
    const payload = send.firstCall.args[0];
    assert.deepStrictEqual(payload.excludeTestsExact, ['Codeunit1.B']);
    assert.strictEqual(payload.runSelectedOnly, true);
    assert.ok(!('testsExact' in payload));
  });

  test('affectedOnly sends no selection, with or without testsExact', async () => {
    const send = sinon.stub().resolves(summary());
    const eng = new ServerExecutionEngine({ send, dispose: sinon.stub().resolves(), capabilities: async () => new Set(['testsExact']) });
    await eng.runTests({ sourcePaths: ['/a'], affectedOnly: true, testsExact: ['Codeunit1.A'], excludeTestsExact: ['Codeunit1.B'], runSelectedOnly: true });
    const payload = send.firstCall.args[0];
    for (const k of ['testsExact', 'excludeTestsExact', 'runSelectedOnly']) { assert.ok(!(k in payload), k); }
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

  test('the warnings of the summary are passed on, with its exit code', async () => {
    const send = sinon.stub().resolves(summary({ exitCode: 6, warnings: ['no test codeunit (Subtype = Test) in the given apps', 7] }));
    const res = await engineWith(send).eng.runTests({ sourcePaths: ['/a'] });
    assert.strictEqual(res.exitCode, 6);
    assert.deepStrictEqual(res.warnings, ['no test codeunit (Subtype = Test) in the given apps']);
  });

  test('a cancel while the capabilities are read: the run is never sent', async () => {
    let answer!: (caps: Set<string>) => void;
    const send = sinon.stub().resolves(summary());
    const eng = new ServerExecutionEngine({
      send, cancel: sinon.stub().resolves(), dispose: sinon.stub().resolves(),
      capabilities: () => new Promise<ReadonlySet<string>>(r => { answer = r; }),
    });
    const run = eng.runTests({ sourcePaths: ['/a'] });
    await eng.cancel();
    answer(new Set());
    assert.strictEqual((await run).summary, undefined);
    sinon.assert.notCalled(send);
  });

  test('a run started after a cancel is sent', async () => {
    const send = sinon.stub().resolves(summary());
    const { eng } = engineWith(send);
    await eng.cancel();
    assert.ok((await eng.runTests({ sourcePaths: ['/a'] })).summary);
    sinon.assert.calledOnce(send);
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
    // Until the run is sent: a run cancelled before that is never sent.
    while (!send.called) { await new Promise(r => setImmediate(r)); }
    cancel.callsFake(async () => { finish(summary({ cancelled: true, exitCode: 130 })); });
    assert.strictEqual(await eng.stop(1000), true);
    sinon.assert.calledOnce(cancel);
    assert.strictEqual((await run).cancelled, true);
  });

  test('stop is false when the run does not end in time', async () => {
    const send = sinon.stub().returns(new Promise(() => { /* never */ }));
    const { eng } = engineWith(send);
    void eng.runTests({ sourcePaths: ['/a'] });
    while (!send.called) { await new Promise(r => setImmediate(r)); }
    assert.strictEqual(await eng.stop(20), false);
  });

  test('a scratch run counts as running too', async () => {
    const send = sinon.stub().returns(new Promise(() => { /* never */ }));
    const { eng } = engineWith(send);
    void eng.executeScratch({ sourcePaths: ['/a'] });
    while (!send.called) { await new Promise(r => setImmediate(r)); }
    assert.strictEqual(await eng.stop(20), false);
  });
});

suite('ServerExecutionEngine: scratch compile errors (AL Runner #10250)', () => {
  const inline = 'C:/Temp/al-runner-execute-1/Inline.al';
  const scratch = path.resolve('scratch', 'scratch1.al');
  const answer = (compilationErrors?: object[]) => ({ exitCode: 3, tests: [], ...(compilationErrors && { compilationErrors }) });
  const execute = (response: object) => new ServerExecutionEngine({ send: sinon.stub().resolves(response), dispose: sinon.stub().resolves() })
    .executeScratch({ inlineCode: 'x', filePath: scratch });

  test('an error in the inline code lands on the scratch file, and the log names that file', async () => {
    const result = await execute(answer([{ file: inline, errors: [`${inline}(7,23): error: expected an expression, found \`;\``] }]));
    assert.deepStrictEqual(result.compileErrors, [{ file: scratch, line: 7, column: 23, message: 'expected an expression, found `;`' }]);
    assert.deepStrictEqual(result.stderrOutput, ['scratch1.al(7,23): expected an expression, found `;`']);
  });

  test('a compiler error keeps its code', async () => {
    const result = await execute(answer([{ file: inline, errors: [`${inline}(5,9): error AL0118: The name 'Foo' does not exist in the current context.`] }]));
    assert.strictEqual(result.compileErrors![0].code, 'AL0118');
  });

  test('exit 3 without compilationErrors only says the code does not compile', async () => {
    const result = await execute(answer());
    assert.deepStrictEqual(result.stderrOutput, ['The code does not compile.']);
    assert.strictEqual(result.compileErrors, undefined);
  });

  test('an error in an app file keeps that file', async () => {
    const app = path.resolve('app', 'Broken.al');
    const result = await execute(answer([{ file: app, errors: [`${app}(5,17): error: expected RParen, found \`;\``] }]));
    assert.strictEqual(result.compileErrors![0].file, app);
    assert.deepStrictEqual(result.stderrOutput, ['Broken.al(5,17): expected RParen, found `;`']);
  });
});

suite('ServerExecutionEngine: scratch failure position (AL Runner #9985)', () => {
  const inline = 'C:/Temp/al-runner-execute-1/Inline.al';
  const scratch = path.resolve('scratch', 'scratch1.al');
  const failed = (frames?: object[]) => ({ exitCode: 1, tests: [{ name: 'Scratch.OnRun', status: 'fail', message: 'boom', ...(frames && { frames }) }] });
  const execute = (response: object) => new ServerExecutionEngine({ send: sinon.stub().resolves(response), dispose: sinon.stub().resolves() })
    .executeScratch({ inlineCode: 'x', filePath: scratch });

  test('a failure in the scratch code is at its frame', async () => {
    const result = await execute(failed([{ name: 'Scratch.OnRun', file: inline, line: 5, column: 9 }]));
    assert.strictEqual(result.tests[0].alSourceLine, 5);
    assert.strictEqual(result.tests[0].alSourceColumn, 9);
  });

  test('a failure inside an app file is at the call in the scratch file', async () => {
    const result = await execute(failed([
      { name: 'Lib.Boom', file: 'C:/app/Lib.al', line: 19, column: 9 },
      { name: 'Scratch.OnRun', file: inline, line: 6, column: 9 },
    ]));
    assert.strictEqual(result.tests[0].alSourceLine, 6);
    assert.strictEqual(result.tests[0].alSourceColumn, 9);
  });

  test('frames only in app files, or none, give no position', async () => {
    for (const frames of [[{ name: 'Lib.Boom', file: 'C:/app/Lib.al', line: 19, column: 9 }], undefined]) {
      const result = await execute(failed(frames));
      assert.strictEqual(result.tests[0].alSourceLine, undefined, JSON.stringify(frames));
      assert.strictEqual(result.tests[0].alSourceColumn, undefined);
    }
  });
});

suite('ServerExecutionEngine: listTests (AL Runner #10245)', () => {
  const listed = [{ codeunit: 50001, codeunitName: 'A Tests', column: 15, file: 'C:/pr/a/Tests.al', line: 6, method: 'Passes', name: 'Codeunit50001.Passes' }];
  const engineWith = (send: sinon.SinonStub, caps: string[] = ['listTests']) =>
    new ServerExecutionEngine({ send, cancel: sinon.stub().resolves(), dispose: sinon.stub().resolves(), capabilities: async () => new Set(caps) });

  test('with the capability it sends listTests with the source paths and gives the tests array', async () => {
    const send = sinon.stub().resolves({ tests: listed, type: 'tests' });
    const result = await engineWith(send).listTests(['C:/pr/a']);
    assert.deepStrictEqual(send.firstCall.args[0], { command: 'listTests', sourcePaths: ['C:/pr/a'] });
    assert.deepStrictEqual(result, listed);
  });

  test('without the capability nothing is sent and the result is undefined', async () => {
    const send = sinon.stub().resolves({ tests: listed, type: 'tests' });
    assert.strictEqual(await engineWith(send, []).listTests(['C:/pr/a']), undefined);
    assert.strictEqual(await new ServerExecutionEngine({ send, dispose: sinon.stub().resolves() }).listTests(['C:/pr/a']), undefined);
    sinon.assert.notCalled(send);
  });

  test('an error answer, or one without a tests array, gives undefined', async () => {
    for (const answer of [{ error: 'unknown field `bogus` for listTests' }, { type: 'tests' }, { tests: listed }]) {
      assert.strictEqual(await engineWith(sinon.stub().resolves(answer)).listTests(['C:/pr/a']), undefined, JSON.stringify(answer));
    }
  });

  test('a send that throws gives undefined', async () => {
    assert.strictEqual(await engineWith(sinon.stub().rejects(new Error('crashed'))).listTests(['C:/pr/a']), undefined);
  });

  test('a pending listing does not make stop() wait', async () => {
    const eng = engineWith(sinon.stub().returns(new Promise(() => { /* never */ })));
    void eng.listTests(['C:/pr/a']);
    await new Promise(r => setImmediate(r));
    assert.strictEqual(await eng.stop(20), true);
  });
});

suite('ServerExecutionEngine: phase lines (announcePhases)', () => {
  const summary = { type: 'summary', passed: 1, failed: 0, errors: 0, total: 1, exitCode: 0, protocolVersion: 2 };
  const testLine = { type: 'test', codeunit: 1, method: 'A', name: 'Codeunit1.A', status: 'pass' };
  const lines = [{ type: 'phase', phase: 'setup' }, { type: 'phase', phase: 'compile' }, { type: 'phase', phase: 'tests' }, testLine];
  const processWith = (caps: string[] | undefined) => {
    const send = sinon.stub().callsFake(async (_p: object, onEvent?: (e: object) => void) => {
      for (const l of lines) { onEvent?.(l); }
      return summary;
    });
    return { send, process: { send, dispose: sinon.stub().resolves(), ...(caps && { capabilities: async () => new Set(caps) }) } };
  };

  test('with the capability and a callback: announcePhases is sent and each phase reaches the callback in order', async () => {
    const { send, process } = processWith(['announcePhases']);
    const phases: string[] = [];
    const tests: object[] = [];
    const result = await new ServerExecutionEngine(process).runTests({ sourcePaths: ['/a'] }, e => tests.push(e), p => phases.push(p));
    assert.strictEqual(send.firstCall.args[0].announcePhases, true);
    assert.deepStrictEqual(phases, ['setup', 'compile', 'tests']);
    assert.strictEqual(tests.length, 1, 'a phase line is not a test');
    assert.strictEqual(result.testEvents!.length, 1);
  });

  test('without the capability the field is not sent', async () => {
    for (const caps of [[], undefined]) {
      const { send, process } = processWith(caps);
      await new ServerExecutionEngine(process).runTests({ sourcePaths: ['/a'] }, undefined, () => {});
      assert.ok(!('announcePhases' in send.firstCall.args[0]), String(caps));
    }
  });

  test('without a callback the field is not sent', async () => {
    const { send, process } = processWith(['announcePhases']);
    await new ServerExecutionEngine(process).runTests({ sourcePaths: ['/a'] });
    assert.ok(!('announcePhases' in send.firstCall.args[0]));
  });
});

suite('ServerExecutionEngine: record events', () => {
  const summary = { type: 'summary', passed: 1, failed: 0, errors: 0, total: 1, exitCode: 0, protocolVersion: 2 };
  const table = { id: 71001, name: 'Chk Line' };
  const write = { kind: 'write', operation: 'insert', ok: true, runTrigger: false, seq: 1, table, temporary: false, file: 'C:/app/Lib.al', line: 25 };
  const load = { kind: 'load', operation: 'load', found: true, seq: 2, table, temporary: false };
  const unknown = { kind: 'lock', operation: 'lock', seq: 3 };
  const processWith = (caps: string[] | undefined, answer: object = summary, lines: object[] = []) => {
    const send = sinon.stub().callsFake(async (_p: object, onEvent?: (e: object) => void) => {
      for (const l of lines) { onEvent?.(l); }
      return answer;
    });
    return { send, engine: new ServerExecutionEngine({ send, dispose: sinon.stub().resolves(), ...(caps && { capabilities: async () => new Set(caps) }) }) };
  };

  test('any one record capability sends recordEvents, on a test run and on a scratch run', async () => {
    for (const cap of ['recordWrites', 'recordLoads', 'recordTransactionEnds']) {
      const run = processWith([cap]);
      await run.engine.runTests({ sourcePaths: ['/a'] });
      assert.strictEqual(run.send.firstCall.args[0].recordEvents, true, cap);
      const scratch = processWith([cap], { exitCode: 0, tests: [] });
      await scratch.engine.executeScratch({ inlineCode: 'x' });
      assert.strictEqual(scratch.send.firstCall.args[0].recordEvents, true, cap);
    }
  });

  test('without a record capability the field is not sent: an older runner refuses it', async () => {
    for (const caps of [['testsExact', 'announcePhases'], [], undefined]) {
      const run = processWith(caps);
      await run.engine.runTests({ sourcePaths: ['/a'] });
      assert.ok(!('recordEvents' in run.send.firstCall.args[0]), String(caps));
      const scratch = processWith(caps, { exitCode: 0, tests: [] });
      await scratch.engine.executeScratch({ inlineCode: 'x' });
      assert.ok(!('recordEvents' in scratch.send.firstCall.args[0]), String(caps));
    }
  });

  test('a run without captures asks for no record events', async () => {
    const { send, engine } = processWith(['recordWrites']);
    await engine.runTests({ sourcePaths: ['/a'], captureValues: false });
    assert.ok(!('recordEvents' in send.firstCall.args[0]));
  });

  test('a test run keeps the events and the truncation flags of each test, without the unknown ones', async () => {
    const lines = [
      { type: 'test', codeunit: 1, method: 'A', name: 'Codeunit1.A', status: 'pass', recordEvents: [write, unknown, load], recordLoadsTruncated: true },
      { type: 'test', codeunit: 1, method: 'B', name: 'Codeunit1.B', status: 'pass', recordEvents: [] },
    ];
    const seen: any[] = [];
    const result = await processWith(['recordWrites'], summary, lines).engine.runTests({ sourcePaths: ['/a'] }, e => seen.push(e.recordEvents));
    assert.deepStrictEqual(result.tests.map(t => t.recordEvents), [[write, load], []]);
    assert.deepStrictEqual(result.tests.map(t => t.recordLoadsTruncated), [true, undefined]);
    assert.deepStrictEqual(result.testEvents!.map(e => e.recordEvents), [[write, load], []]);
    assert.deepStrictEqual(seen, [[write, load], []], 'the streamed line is filtered too');
  });

  test('a test line without record events gets none', async () => {
    const lines = [{ type: 'test', codeunit: 1, method: 'A', name: 'Codeunit1.A', status: 'pass' }];
    const result = await processWith([], summary, lines).engine.runTests({ sourcePaths: ['/a'] });
    assert.ok(!('recordEvents' in result.tests[0]));
    assert.ok(!('recordEvents' in result.testEvents![0]));
  });

  test('a scratch run keeps them per test, with the inline file pointed at the scratch file', async () => {
    const scratch = path.resolve('scratch', 'scratch1.al');
    const inline = { ...write, file: 'C:/Temp/al-runner-execute-1/Inline.al' };
    const answer = { exitCode: 0, tests: [{ name: 'Scratch.OnRun', status: 'pass', recordEvents: [inline, unknown, write], recordEventsTruncated: true }] };
    const result = await processWith(['recordWrites'], answer).engine.executeScratch({ inlineCode: 'x', filePath: scratch });
    assert.deepStrictEqual(result.tests[0].recordEvents, [{ ...write, file: scratch }, write]);
    assert.strictEqual(result.tests[0].recordEventsTruncated, true);
  });

  test('a cancel while the capabilities are read: the scratch run is never sent', async () => {
    let answer!: (caps: Set<string>) => void;
    const send = sinon.stub().resolves({ exitCode: 0, tests: [] });
    const eng = new ServerExecutionEngine({
      send, cancel: sinon.stub().resolves(), dispose: sinon.stub().resolves(),
      capabilities: () => new Promise<ReadonlySet<string>>(r => { answer = r; }),
    });
    const run = eng.executeScratch({ inlineCode: 'x' });
    await eng.cancel();
    answer(new Set());
    assert.strictEqual((await run).exitCode, 1);
    sinon.assert.notCalled(send);
  });
});

suite('ServerExecutionEngine: profile', () => {
  const engineAnswering = (summary: object) => {
    const send = sinon.stub().resolves({ type: 'summary', ...summary });
    return { send, engine: new ServerExecutionEngine({ send, dispose: sinon.stub().resolves() }) };
  };

  test('a request with a profile path sends it in instrumentation mode', async () => {
    const { send, engine } = engineAnswering({});
    await engine.runTests({ sourcePaths: ['/a'], captureValues: false, profile: { path: 'C:\\p\\1-A.alcpuprofile' } });
    const payload = send.firstCall.args[0];
    assert.deepStrictEqual(payload.profile, { path: 'C:\\p\\1-A.alcpuprofile', mode: 'instrumentation' });
    assert.strictEqual(payload.captureValues, false);
  });

  test('a request without a profile sends no profile key', async () => {
    const { send, engine } = engineAnswering({});
    await engine.runTests({ sourcePaths: ['/a'] });
    assert.ok(!('profile' in send.firstCall.args[0]));
  });

  test('the files of the summary become profileFiles; non-strings are dropped', async () => {
    assert.deepStrictEqual((await engineAnswering({ profile: { files: ['a'] } }).engine.runTests({ sourcePaths: ['/a'] })).profileFiles, ['a']);
    assert.deepStrictEqual((await engineAnswering({ profile: { files: ['a', 3, null, 'b'] } }).engine.runTests({ sourcePaths: ['/a'] })).profileFiles, ['a', 'b']);
  });

  test('a summary without a profile gives no profileFiles', async () => {
    assert.strictEqual((await engineAnswering({}).engine.runTests({ sourcePaths: ['/a'] })).profileFiles, undefined);
    assert.strictEqual((await engineAnswering({ profile: {} }).engine.runTests({ sourcePaths: ['/a'] })).profileFiles, undefined);
  });
});

suite('ServerExecutionEngine: skipped dependencies and order hints', () => {
  const run = (summary: object) => new ServerExecutionEngine({ send: sinon.stub().resolves({ type: 'summary', ...summary }), dispose: sinon.stub().resolves() })
    .runTests({ sourcePaths: ['/a'] });
  const dep = { id: 'd1', name: 'Base App', publisher: 'Microsoft', version: '27.0.0.0', reason: 'no source' };
  const hint = { name: 'Codeunit50100.Foo', orderHint: 'passes alone, fails after Codeunit50100.Bar' };

  test('both lists of the summary are on the result, as sent', async () => {
    const result = await run({ skippedDependencies: [dep], orderHints: [hint] });
    assert.deepStrictEqual(result.skippedDependencies, [dep]);
    assert.deepStrictEqual(result.orderHints, [hint]);
  });

  test('absent, empty or not a list gives no key', async () => {
    for (const summary of [{}, { skippedDependencies: [], orderHints: [] }, { skippedDependencies: 'x', orderHints: { name: 'a' } }]) {
      const result = await run(summary);
      assert.ok(!('skippedDependencies' in result), JSON.stringify(summary));
      assert.ok(!('orderHints' in result), JSON.stringify(summary));
    }
  });

  test('an entry with a used field that is not a string is dropped', async () => {
    const result = await run({
      skippedDependencies: [null, 'x', { ...dep, reason: 3 }, { name: 'only a name' }, dep],
      orderHints: [null, { name: 'Codeunit1.A' }, { name: 5, orderHint: 'x' }, hint],
    });
    assert.deepStrictEqual(result.skippedDependencies, [dep]);
    assert.deepStrictEqual(result.orderHints, [hint]);
  });

  test('only malformed entries give no key', async () => {
    const result = await run({ skippedDependencies: [{ name: 1 }], orderHints: [7] });
    assert.ok(!('skippedDependencies' in result));
    assert.ok(!('orderHints' in result));
  });
});
