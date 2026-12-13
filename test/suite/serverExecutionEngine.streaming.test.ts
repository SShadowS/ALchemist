import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { ServerExecutionEngine } from '../../src/execution/serverExecutionEngine';
import { TestEvent } from '../../src/execution/protocolV2Types';

class StubProcess {
  public lastPayload: any;
  public lastOnEvent: ((e: any) => void) | undefined;
  public canceled = false;
  constructor(private readonly response: any, private readonly events: any[] = []) {}
  async send(payload: any, onEvent?: any): Promise<any> {
    this.lastPayload = payload;
    this.lastOnEvent = onEvent;
    if (onEvent) { for (const ev of this.events) { onEvent(ev); } }
    return this.response;
  }
  async cancel(): Promise<void> { this.canceled = true; }
  async dispose(): Promise<void> { /* no-op */ }
  isHealthy(): boolean { return true; }
}

suite('ServerExecutionEngine: recorded v3 runTests', () => {
  const wire = fs.readFileSync(path.resolve(__dirname, '../../../test/fixtures/v3-wire/runtests.ndjson'), 'utf8')
    .split('\n').filter(l => l).map(l => JSON.parse(l));
  const run = () => new ServerExecutionEngine(new StubProcess(
    wire.find(l => l.type === 'summary'), wire.filter(l => l.type === 'test'),
  )).runTests({ sourcePaths: ['x'], iterationTracking: true, coverage: true }, () => {});

  test('asks for the full coverage table: "hit" would make every file 100% covered', async () => {
    const stub = new StubProcess({ type: 'summary', protocolVersion: 2 });
    await new ServerExecutionEngine(stub).runTests({ sourcePaths: ['x'], coverage: true });
    assert.strictEqual(stub.lastPayload.coverage, true);
  });

  test('`perTestCoverage` is asked for and handed on as the runner sent it', async () => {
    const perTestCoverage = [{ test: 'Codeunit1.A', coverage: [{ file: 'C:/app/A.al', statements: [{ id: 1, scope: 'A', line: 2, column: 1, hits: 1 }] }] }];
    const stub = new StubProcess({ type: 'summary', protocolVersion: 2, perTestCoverage });
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: ['x'], coverage: true, perTestCoverage: true });
    assert.strictEqual(stub.lastPayload.perTestCoverage, true);
    assert.deepStrictEqual(result.perTestCoverage, perTestCoverage);
    const none = await new ServerExecutionEngine(new StubProcess({ type: 'summary', protocolVersion: 2 })).runTests({ sourcePaths: ['x'] });
    assert.strictEqual(none.perTestCoverage, undefined);
  });

  test('sends `tdd` only when asked: it is part of the runner\'s compile cache key', async () => {
    const stub = new StubProcess({ type: 'summary', protocolVersion: 2 });
    const engine = new ServerExecutionEngine(stub);
    await engine.runTests({ sourcePaths: ['x'], tdd: true });
    assert.strictEqual(stub.lastPayload.tdd, true);
    await engine.runTests({ sourcePaths: ['x'] });
    assert.ok(!('tdd' in stub.lastPayload));
  });

  test('every capture gets the file of its statement from the coverage table', async () => {
    const result = await run();
    assert.ok(result.capturedValues.length > 0);
    for (const cv of result.capturedValues) {
      assert.ok(/src\/(Lib|Tests)\.al$/.test(cv.sourceFile), `${cv.scopeName}#${cv.statementId} -> ${cv.sourceFile}`);
    }
    const a = result.capturedValues.find(cv => cv.variableName === 'a')!;
    assert.ok(a.sourceFile.endsWith('src/Tests.al'));
    const i = result.capturedValues.find(cv => cv.scopeName === 'DoLoop' && cv.variableName === 'i')!;
    assert.ok(i.sourceFile.endsWith('src/Lib.al'));
  });

  test('apps that do not compile: the errors with their positions, and their texts for the log', async () => {
    const texts = ['bad/src/Broken.al(6,13): error: expected an expression, found `;`', 'bad/src/Broken.al(6,13): error: expected RParen, found `;`'];
    const stub = new StubProcess({ type: 'summary', protocolVersion: 2, exitCode: 3, total: 0,
      compilationErrors: [{ file: 'bad/src/Broken.al', errors: texts }] });
    const result = await new ServerExecutionEngine(stub).runTests({ sourcePaths: ['bad'] });
    assert.strictEqual(result.exitCode, 3);
    assert.deepStrictEqual(result.stderrOutput, texts);
    assert.deepStrictEqual(result.compileErrors, [
      { file: path.resolve('bad/src/Broken.al'), line: 6, column: 13, message: 'expected an expression, found `;`' },
      { file: path.resolve('bad/src/Broken.al'), line: 6, column: 13, message: 'expected RParen, found `;`' },
    ]);
  });

  test('a run that compiles has no compileErrors', async () => {
    const result = await run();
    assert.strictEqual(result.compileErrors, undefined);
    assert.deepStrictEqual(result.stderrOutput, []);
  });

  test('scratch code that does not compile says so', async () => {
    const stub = new StubProcess({ exitCode: 3, tests: [], warnings: ['no codeunit with an OnRun trigger in the app'] });
    const result = await new ServerExecutionEngine(stub).executeScratch({ inlineCode: 'x', filePath: 's.al' });
    assert.deepStrictEqual(result.stderrOutput, ['The code does not compile.']);
  });

  test('a capture takes its own file (AL Runner #9986), with no coverage table at all', async () => {
    const ev: any = { type: 'test', name: 'x', method: 'X', status: 'pass',
      capturedValues: [{ scopeName: 'X', variableName: 'v', value: 1, statementId: 999, file: 'C:/app/src/X.al', line: 3 }] };
    const stub = new StubProcess({ type: 'summary', protocolVersion: 2 }, [ev]);
    const result = await new ServerExecutionEngine(stub).runTests({ sourcePaths: ['x'] }, () => {});
    assert.strictEqual(result.capturedValues[0].sourceFile, 'C:/app/src/X.al');
  });

  test('the Message() calls of a test come as texts on the test and on the result (AL Runner #9984)', async () => {
    const result = await run();
    const messages = result.tests.find(t => t.name === 'Messages')!;
    assert.deepStrictEqual(messages.messages, ['M1', 'M2']);
    assert.deepStrictEqual(result.messages, ['M1', 'M2', 'nobody listens']);
    // The records, with their statement and loop tags, stay on the test line.
    assert.strictEqual(result.testEvents!.find(e => e.method === 'Messages')!.messages![0].statementId, 26);
  });

  test('a capture whose statement is not in the table keeps no file and is not placed', async () => {
    const ev: any = { type: 'test', name: 'x', method: 'X', status: 'pass',
      capturedValues: [{ scopeName: 'X', variableName: 'v', value: 1, statementId: 999 }] };
    const stub = new StubProcess({ type: 'summary', protocolVersion: 2, coverage: [] }, [ev]);
    const result = await new ServerExecutionEngine(stub).runTests({ sourcePaths: ['x'] }, () => {});
    assert.strictEqual(result.capturedValues[0].sourceFile, '');
  });

  test('the loops of the tests are not merged: they stay on each test line', async () => {
    const result = await run();
    assert.deepStrictEqual(result.iterations, []);
    assert.strictEqual(result.testEvents![0].loops!.length, 4);
    assert.strictEqual(result.testEvents![0].loops![0].line, 9);
  });

  test('the result carries no protocol version', async () => {
    const result = await run();
    assert.ok(!('protocolVersion' in result));
  });
});

suite('ServerExecutionEngine: recorded v3 execute', () => {
  const recorded = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../test/fixtures/v3-wire/execute-inline.json'), 'utf8'));
  const run = async () => {
    const stub = new StubProcess(JSON.parse(JSON.stringify(recorded)));
    const result = await new ServerExecutionEngine(stub).executeScratch({ sourcePaths: ['x'], iterationTracking: true });
    return { stub, result };
  };

  test('asks for coverage: it is the only source of positions', async () => {
    const { stub } = await run();
    assert.deepStrictEqual(stub.lastPayload, {
      command: 'execute', captureValues: true, sourcePaths: ['x'], iterationTracking: true, coverage: true,
    });
  });

  test('the statement table lands in coverageV2, and the line coverage is derived from it', async () => {
    const { result } = await run();
    // What the scratch gutters, the dimming and the coverage percentage read.
    assert.deepStrictEqual(result.coverage.map(e => e.lines), [[
      { number: 8, hits: 1 }, { number: 9, hits: 3 }, { number: 10, hits: 3 }, { number: 12, hits: 1 },
    ]]);
    assert.strictEqual(result.coverage[0].filename, result.coverageV2![0].file);
    assert.strictEqual(result.coverageV2!.length, 1);
    assert.ok(result.coverageV2![0].statements!.length > 0);
  });

  test('inline code: every position in the generated Inline.al is moved to the scratch file', async () => {
    const stub = new StubProcess(JSON.parse(JSON.stringify(recorded).split('${TMP}').join('C:/Temp/al-runner-execute-42')));
    const result = await new ServerExecutionEngine(stub).executeScratch({
      inlineCode: 'codeunit 50000 S { }', filePath: 'C:\\scratch\\scratch1.al', sourcePaths: ['C:/app'], iterationTracking: true,
    });
    assert.deepStrictEqual(stub.lastPayload, {
      command: 'execute', captureValues: true, code: 'codeunit 50000 S { }', sourcePaths: ['C:/app'], iterationTracking: true, coverage: true,
    });
    assert.deepStrictEqual(result.coverageV2!.map(f => f.file), ['C:\\scratch\\scratch1.al']);
    assert.strictEqual(result.coverage[0].filename, 'C:\\scratch\\scratch1.al');
    assert.strictEqual(result.iterations[0].sourceFile, 'C:\\scratch\\scratch1.al');
    assert.ok(result.capturedValues.length > 0);
    for (const cv of result.capturedValues) { assert.strictEqual(cv.sourceFile, 'C:\\scratch\\scratch1.al'); }
  });

  test('inline code: a file of the app keeps its path', async () => {
    const response = { exitCode: 0, tests: [], messages: [], coverage: [
      { file: 'C:/Temp/al-runner-execute-42/Inline.al', statements: [] }, { file: 'C:/app/src/Lib.al', statements: [] },
    ] };
    const result = await new ServerExecutionEngine(new StubProcess(response)).executeScratch({ inlineCode: 'x', filePath: 'S.al' });
    assert.deepStrictEqual(result.coverageV2!.map(f => f.file), ['S.al', 'C:/app/src/Lib.al']);
  });

  test('every capture gets the file of its statement', async () => {
    const { result } = await run();
    assert.ok(result.capturedValues.length > 0);
    for (const cv of result.capturedValues) { assert.ok(cv.sourceFile.endsWith('/Inline.al'), cv.sourceFile); }
  });

  test('messages keep their statement ids, and the loop its steps', async () => {
    const { result } = await run();
    assert.deepStrictEqual(result.messages, ['LOOP_MSG_1', 'LOOP_MSG_2', 'LOOP_MSG_3', 'FINAL_MSG']);
    assert.deepStrictEqual(result.structuredMessages!.map(m => m.statementId), [4, 4, 4, 6]);
    assert.strictEqual(result.iterations.length, 1);
    assert.deepStrictEqual(result.iterations[0].steps.map(s => s.messages), [['LOOP_MSG_1'], ['LOOP_MSG_2'], ['LOOP_MSG_3']]);
  });

  test('a not-run scratch codeunit is reported with its reason', async () => {
    const stub = new StubProcess({ exitCode: 7, messages: [], coverage: [],
      tests: [{ name: 'Codeunit50000.OnRun', method: 'OnRun', status: 'error', notRun: true, message: 'NotRun: out-of-scope: x is outside the workspace' }] });
    const result = await new ServerExecutionEngine(stub).executeScratch({ sourcePaths: ['x'] });
    assert.strictEqual(result.exitCode, 7);
    assert.strictEqual(result.tests[0].status, 'errored');
    assert.ok(result.tests[0].message!.includes('outside the workspace'));
  });
});

suite('ServerExecutionEngine v2 passthrough', () => {
  test('no test lines: no tests and no events', async () => {
    const stub = new StubProcess({
      type: 'summary', exitCode: 0, passed: 0, failed: 0, errors: 0, total: 0, protocolVersion: 2,
    });
    const result = await new ServerExecutionEngine(stub).runTests({ sourcePaths: ['./src'] });
    assert.deepStrictEqual(result.tests, []);
    assert.deepStrictEqual(result.testEvents, []);
  });

  test('no coverage asked: the field is left out', async () => {
    const stub = new StubProcess({ type: 'summary', protocolVersion: 2 });
    await new ServerExecutionEngine(stub).runTests({ sourcePaths: ['./src'] });
    assert.ok(!('coverage' in stub.lastPayload));
  });

  test('a v3 test line: the result is named by method, the raw line is kept', async () => {
    const ev: any = { type: 'test', name: 'Codeunit50301.RunsLoop', codeunit: 50301, method: 'RunsLoop', status: 'pass' };
    const stub = new StubProcess({ type: 'summary', protocolVersion: 2, passed: 1, total: 1 }, [ev]);
    const result = await new ServerExecutionEngine(stub).runTests({ sourcePaths: ['./src'] }, () => {});
    assert.strictEqual(result.tests[0].name, 'RunsLoop');
    assert.deepStrictEqual(result.testEvents, [ev]);
  });

  test('not run, skipped and timed out are errored in result.tests', async () => {
    const evs: any[] = [
      { type: 'test', name: 'a', method: 'A', status: 'error', notRun: true },
      { type: 'test', name: 'b', method: 'B', status: 'skipped', skipped: true },
      { type: 'test', name: 'c', method: 'C', status: 'error', notRun: true, clock: 'cpu' },
    ];
    const stub = new StubProcess({ type: 'summary', protocolVersion: 2 }, evs);
    const result = await new ServerExecutionEngine(stub).runTests({ sourcePaths: ['./src'] }, () => {});
    assert.deepStrictEqual(result.tests.map(t => t.status), ['errored', 'errored', 'errored']);
  });

  test('the summary keeps notRun, skipped and flagged', async () => {
    const stub = new StubProcess({
      type: 'summary', protocolVersion: 2, exitCode: 7,
      passed: 3, failed: 0, errors: 2, notRun: 2, skipped: 1, flagged: 1, total: 6,
    });
    const result = await new ServerExecutionEngine(stub).runTests({ sourcePaths: ['./src'] });
    assert.deepStrictEqual(result.summary, { passed: 3, failed: 0, errors: 2, total: 6, notRun: 2, skipped: 1, flagged: 1 });
    assert.strictEqual(result.exitCode, 7);
  });

  test('onTest callback fires per streaming test event', async () => {
    const ev1: any = { type: 'test', name: 'A', status: 'pass', durationMs: 1 };
    const ev2: any = { type: 'test', name: 'B', status: 'fail', durationMs: 2,
                       message: 'oops', errorKind: 'runtime' };
    const stub = new StubProcess({
      type: 'summary', exitCode: 1, passed: 1, failed: 1, errors: 0, total: 2, protocolVersion: 2,
    }, [ev1, ev2]);
    const engine = new ServerExecutionEngine(stub);
    const seen: TestEvent[] = [];
    const result = await engine.runTests({ sourcePaths: ['./src'] }, (e) => seen.push(e));
    assert.strictEqual(seen.length, 2);
    assert.strictEqual(seen[0].name, 'A');
    assert.strictEqual(result.tests.length, 2);
    assert.strictEqual(result.tests[1].errorKind, 'runtime');
  });

  test('preserves pass→passed status mapping (Plan B+D regression)', async () => {
    const ev: any = { type: 'test', name: 'A', status: 'pass', durationMs: 1 };
    const stub = new StubProcess({
      type: 'summary', exitCode: 0, passed: 1, failed: 0, errors: 0, total: 1, protocolVersion: 2,
    }, [ev]);
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: ['./src'] }, () => {});
    assert.strictEqual(result.tests[0].status, 'passed');
  });

  test('cancel forwards to ServerProcess', async () => {
    const stub = new StubProcess({});
    const engine = new ServerExecutionEngine(stub);
    await engine.cancel();
    assert.strictEqual(stub.canceled, true);
  });

  test('summary cancelled:true sets result.cancelled', async () => {
    const stub = new StubProcess({
      type: 'summary', exitCode: 0, passed: 0, failed: 0, errors: 0, total: 0,
      cancelled: true, protocolVersion: 2,
    });
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: ['./src'] });
    assert.strictEqual(result.cancelled, true);
  });

  test('summary coverage maps to result.coverageV2', async () => {
    const stub = new StubProcess({
      type: 'summary', exitCode: 0, passed: 0, failed: 0, errors: 0, total: 0,
      coverage: [{ file: 'src/Foo.al', lines: [{ line: 1, hits: 1 }],
                   totalStatements: 1, hitStatements: 1 }],
      protocolVersion: 2,
    });
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: ['./src'], coverage: true });
    assert.strictEqual(result.coverageV2!.length, 1);
    assert.strictEqual(result.coverageV2![0].file, 'src/Foo.al');
    // The line coverage is derived per file; this file has no statement rows.
    assert.deepStrictEqual(result.coverage, [{ className: '', filename: 'src/Foo.al', lineRate: 0, lines: [] }]);
  });

  test('an answer without a summary line is a failure, not a v1 result', async () => {
    const stub = new StubProcess({
      tests: [{ name: 'X', status: 'pass', durationMs: 5 }],
      passed: 1, failed: 0, errors: 0, total: 1, exitCode: 0,
    });
    const result = await new ServerExecutionEngine(stub).runTests({ sourcePaths: ['./src'] });
    assert.deepStrictEqual(result.tests, []);
    assert.strictEqual(result.exitCode, 1);
    assert.ok(result.stderrOutput[0].includes('without a summary'));
  });

  test('v2 test event populates v2 fields on TestResult', async () => {
    const ev: any = {
      type: 'test', name: 'F', status: 'fail', durationMs: 10,
      message: 'boom', errorKind: 'assertion',
      alSourceFile: 'src/X.al', alSourceLine: 42, alSourceColumn: 5,
      stackFrames: [{ name: 'Foo.Bar', line: 42, presentationHint: 'normal' }],
      messages: ['inside'], capturedValues: [{ scopeName: 's', variableName: 'v', value: '1', statementId: 0 }],
    };
    const stub = new StubProcess({
      type: 'summary', exitCode: 1, passed: 0, failed: 1, errors: 0, total: 1, protocolVersion: 2,
    }, [ev]);
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: ['./src'] }, () => {});
    const t = result.tests[0];
    assert.strictEqual(t.alSourceFile, 'src/X.al');
    assert.strictEqual(t.errorKind, 'assertion');
    assert.strictEqual(t.stackFrames!.length, 1);
    assert.deepStrictEqual(t.messages, ['inside']);
    assert.strictEqual(t.capturedValues!.length, 1);
  });

  test('error response without type still maps to failureResult', async () => {
    const stub = new StubProcess({ error: 'sourcePaths is required' });
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: [] });
    assert.strictEqual(result.tests.length, 0);
    assert.deepStrictEqual(result.stderrOutput, ['sourcePaths is required']);
    assert.strictEqual(result.exitCode, 1);
  });

  test('v2 error-summary routes to failureResult', async () => {
    // A v2 server emits validation failures as a Summary line carrying `error`.
    // The early-error guard must catch this case (broadened from `!response.type`).
    const stub = new StubProcess({
      type: 'summary', error: 'sourcePaths is required',
      exitCode: 2, passed: 0, failed: 0, errors: 0, total: 0, protocolVersion: 2,
    });
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: [] });
    assert.deepStrictEqual(result.stderrOutput, ['sourcePaths is required']);
    assert.strictEqual(result.tests.length, 0);
    assert.strictEqual(result.exitCode, 1);  // failureResult always uses 1
  });

  test('executeScratch does not pass onEvent', async () => {
    const stub = new StubProcess({
      tests: [], messages: ['hello'], capturedValues: [],
      iterations: [], exitCode: 0, passed: 0, failed: 0, errors: 0, total: 0,
    });
    const engine = new ServerExecutionEngine(stub);
    await engine.executeScratch({ inlineCode: 'message(\'hi\');' });
    assert.strictEqual(stub.lastOnEvent, undefined,
      'executeScratch must NOT pass onEvent — scratch is single-response');
  });

  test('all v2 flags compose into payload', async () => {
    const stub = new StubProcess({
      type: 'summary', exitCode: 0, passed: 0, failed: 0, errors: 0, total: 0, protocolVersion: 2,
    });
    const engine = new ServerExecutionEngine(stub);
    await engine.runTests({
      sourcePaths: ['./src'],
      iterationTracking: true,
      coverage: true,
    });
    // v3 refuses a request with a field it does not know, so this is the whole payload.
    assert.deepStrictEqual(stub.lastPayload, {
      command: 'runtests',
      sourcePaths: ['./src'],
      captureValues: true,           // default
      iterationTracking: true,
      coverage: true,
    });
  });

  test('malformed coverage (non-array) leaves coverageV2 undefined', async () => {
    const stub = new StubProcess({
      type: 'summary', exitCode: 0, passed: 0, failed: 0, errors: 0, total: 0,
      coverage: 'not an array',  // intentionally wrong shape
      protocolVersion: 2,
    });
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: ['./src'], coverage: true });
    assert.strictEqual(result.coverageV2, undefined);
  });

  test('v2 flattens per-test messages into top-level result.messages', async () => {
    const ev1: any = {
      type: 'test', name: 'A', status: 'pass', durationMs: 1,
      messages: ['hello from A', 'second from A'],
    };
    const ev2: any = {
      type: 'test', name: 'B', status: 'pass', durationMs: 1,
      messages: ['from B'],
    };
    const stub = new StubProcess({
      type: 'summary', exitCode: 0, passed: 2, failed: 0, errors: 0, total: 2, protocolVersion: 2,
    }, [ev1, ev2]);
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: ['./src'] }, () => {});
    assert.deepStrictEqual(result.messages, ['hello from A', 'second from A', 'from B']);
    // Per-test still works:
    assert.deepStrictEqual(result.tests[0].messages, ['hello from A', 'second from A']);
    assert.deepStrictEqual(result.tests[1].messages, ['from B']);
  });

  test('v2 flattens per-test capturedValues into top-level result.capturedValues (v1 shape)', async () => {
    const ev: any = {
      type: 'test', name: 'A', status: 'pass', durationMs: 1,
      alSourceFile: 'src/Calc.Codeunit.al',
      capturedValues: [
        { scopeName: 's1', objectName: 'CodeunitFoo', variableName: 'x', value: '1', statementId: 0 },
        { scopeName: 's2', objectName: 'CodeunitFoo', variableName: 'y', value: 42, statementId: 1 },
      ],
    };
    const stub = new StubProcess({
      type: 'summary', exitCode: 0, passed: 1, failed: 0, errors: 0, total: 1, protocolVersion: 2,
    }, [ev]);
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: ['./src'] });
    assert.strictEqual(result.capturedValues.length, 2);
    // v1 shape: sourceFile (from alSourceFile), value as string.
    assert.strictEqual(result.capturedValues[0].sourceFile, 'src/Calc.Codeunit.al');
    assert.strictEqual(result.capturedValues[0].variableName, 'x');
    assert.strictEqual(result.capturedValues[0].value, '1');
    // Numeric value JSON-stringified per v2ToV1Captured.
    assert.strictEqual(result.capturedValues[1].value, '42');
  });

  test('v2 with no per-test data → empty top-level arrays', async () => {
    const ev: any = { type: 'test', name: 'A', status: 'pass', durationMs: 1 };
    const stub = new StubProcess({
      type: 'summary', exitCode: 0, passed: 1, failed: 0, errors: 0, total: 1, protocolVersion: 2,
    }, [ev]);
    const engine = new ServerExecutionEngine(stub);
    const result = await engine.runTests({ sourcePaths: ['./src'] });
    assert.deepStrictEqual(result.messages, []);
    assert.deepStrictEqual(result.capturedValues, []);
  });
});

suite('v2ToV1Captured translator', () => {
  test('v2ToV1Captured without alSourceFile falls back to objectName (legacy)', () => {
    const { v2ToV1Captured } = require('../../src/execution/captureValueAdapter');
    const v2: any = { scopeName: 's', objectName: 'Codeunit Foo', variableName: 'x', value: '1', statementId: 0 };
    const v1 = v2ToV1Captured(v2);
    assert.strictEqual(v1.sourceFile, 'Codeunit Foo');
  });

  test('v2ToV1Captured with alSourceFile prefers it over objectName', () => {
    const { v2ToV1Captured } = require('../../src/execution/captureValueAdapter');
    const v2: any = { scopeName: 's', objectName: 'Codeunit Foo', variableName: 'x', value: '1', statementId: 0 };
    const v1 = v2ToV1Captured(v2, 'src/Foo.al');
    assert.strictEqual(v1.sourceFile, 'src/Foo.al');
  });

  test('v2ToV1Captured prefers capture own alSourceFile over fallback', () => {
    const { v2ToV1Captured } = require('../../src/execution/captureValueAdapter');
    const v2: any = {
      scopeName: 's',
      objectName: 'CU1',
      alSourceFile: 'CU1.al',  // per-capture (most specific)
      variableName: 'myint',
      value: '1',
      statementId: 0,
    };
    // Fallback would be the test event's alSourceFile (the test codeunit's file).
    // Capture's own alSourceFile must win.
    const v1 = v2ToV1Captured(v2, 'TestCU1.al');
    assert.strictEqual(v1.sourceFile, 'CU1.al');
  });

  test('v2ToV1Captured without per-capture alSourceFile falls back to event arg', () => {
    const { v2ToV1Captured } = require('../../src/execution/captureValueAdapter');
    const v2: any = { scopeName: 's', objectName: 'CU1', variableName: 'x', value: '1', statementId: 0 };
    const v1 = v2ToV1Captured(v2, 'TestCU1.al');
    assert.strictEqual(v1.sourceFile, 'TestCU1.al');
  });
});
