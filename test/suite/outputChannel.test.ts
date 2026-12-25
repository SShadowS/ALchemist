import * as assert from 'assert';
import * as vscode from 'vscode';
import { AlchemistOutputChannel } from '../../src/output/outputChannel';
import { ExecutionResult } from '../../src/runner/outputParser';

interface RecordedOutputChannel {
  name: string;
  lines: string[];
  calls: Array<{ method: string; value?: unknown }>;
  clearCalls: number;
  showCalls: boolean[];
  disposed: boolean;
}

function outputChannels(): RecordedOutputChannel[] {
  return (vscode.window as any).__outputChannels as RecordedOutputChannel[];
}

function lastOutputChannel(): RecordedOutputChannel {
  const channels = outputChannels();
  assert.ok(channels.length > 0, 'expected an output channel to have been created');
  return channels[channels.length - 1];
}

function makeResult(overrides: Partial<ExecutionResult> = {}): ExecutionResult {
  return {
    mode: 'scratch',
    tests: [],
    messages: [],
    stderrOutput: [],
    summary: undefined,
    coverage: [],
    exitCode: 0,
    durationMs: 0,
    capturedValues: [],
    cached: false,
    iterations: [],
    ...overrides,
  };
}

suite('AlchemistOutputChannel', () => {
  setup(() => {
    outputChannels().splice(0);
  });

  test('constructor creates the named channel and writes the version banner', () => {
    const output = new AlchemistOutputChannel('1.2.3');
    const channel = lastOutputChannel();

    assert.strictEqual(channel.name, 'ALchemist');
    assert.deepStrictEqual(channel.lines, ['ALchemist v1.2.3 loaded']);
    assert.deepStrictEqual(channel.calls, [
      { method: 'appendLine', value: 'ALchemist v1.2.3 loaded' },
    ]);

    output.dispose();
    assert.strictEqual(channel.disposed, true);
  });

  test('displayResult formats scratch output, diagnostics, coverage, and unresolved scopes', () => {
    const output = new AlchemistOutputChannel('1.2.3');
    const channel = lastOutputChannel();

    output.displayResult(makeResult({
      mode: 'scratch',
      durationMs: 37,
      messages: ['first message', 'second message'],
      stderrOutput: ['compiler error'],
      unresolvedScopes: ['Codeunit 50100.Run', 'Page 50101.Open'],
      coverage: [
        {
          className: 'A',
          filename: 'src/A.al',
          lineRate: 0.5,
          lines: [
            { number: 1, hits: 1 },
            { number: 2, hits: 0 },
          ],
        },
        {
          className: 'B',
          filename: 'src/B.al',
          lineRate: 1,
          lines: [{ number: 4, hits: 3 }],
        },
      ],
    }), 'Scratch.al');

    assert.strictEqual(channel.clearCalls, 0);
    assert.strictEqual(channel.lines[0], 'ALchemist v1.2.3 loaded');
    assert.ok(channel.lines[1].startsWith('━━━ ALchemist v1.2.3 ━'), `unexpected header: ${channel.lines[1]}`);
    assert.ok(!channel.lines.some(l => /protocol/i.test(l)), 'no protocol text anywhere');
    assert.ok(channel.lines.includes('  ▶ Scratch.al (scratch)'));
    assert.ok(channel.lines.includes('  ⏱ 37ms'));

    assert.ok(channel.lines.includes(
      'Iteration tracking could not resolve these scopes (their loops are not shown):',
    ));
    assert.ok(channel.lines.includes('  Codeunit 50100.Run'));
    assert.ok(channel.lines.includes('  Page 50101.Open'));

    assert.ok(channel.lines.includes('  Messages:'));
    assert.ok(channel.lines.includes('    first message'));
    assert.ok(channel.lines.includes('    second message'));

    assert.ok(channel.lines.includes('  Errors:'));
    assert.ok(channel.lines.includes('    compiler error'));
    assert.ok(channel.lines.includes('  Coverage: 2/3 statements (66.7%)'));
    assert.strictEqual(channel.lines[channel.lines.length - 1], '━'.repeat(60));

    assert.deepStrictEqual(channel.showCalls, [], 'stderr output must not open the panel');
  });

  test('two results keep both blocks: the channel is never cleared', () => {
    const output = new AlchemistOutputChannel('1.2.3');
    const channel = lastOutputChannel();

    output.displayResult(makeResult({ mode: 'test', durationMs: 11 }), 'First.al');
    output.displayResult(makeResult({ mode: 'test', durationMs: 22 }), 'Second.al');

    assert.strictEqual(channel.clearCalls, 0);
    assert.ok(channel.lines.includes('  ▶ First.al (test)'));
    assert.ok(channel.lines.includes('  ▶ Second.al (test)'));
    assert.strictEqual(channel.lines.filter(l => l.startsWith('━━━ ALchemist v1.2.3 ')).length, 2);
  });

  test('a test run that failed to compile prints the errors', () => {
    const output = new AlchemistOutputChannel('1.2.3');
    const channel = lastOutputChannel();

    output.displayResult(makeResult({ mode: 'test', exitCode: 1, stderrOutput: ['error AL0118: no such name', 'second line'] }), 'MainApp');

    const at = channel.lines.indexOf('  Errors:');
    assert.ok(at > 0, 'the errors block is printed');
    assert.deepStrictEqual(channel.lines.slice(at, at + 4), ['  Errors:', '    error AL0118: no such name', '    second line', '']);
    assert.deepStrictEqual(channel.showCalls, []);
  });

  test('the warnings of the runner are printed: why an app ran no test', () => {
    const output = new AlchemistOutputChannel('1.2.3');
    const channel = lastOutputChannel();

    output.displayResult(makeResult({ mode: 'test', exitCode: 6, warnings: ['no test codeunit (Subtype = Test) in the given apps'] }), 'MainApp');

    const at = channel.lines.indexOf('  Warnings:');
    assert.ok(at > 0, 'the warnings block is printed');
    assert.strictEqual(channel.lines[at + 1], '    no test codeunit (Subtype = Test) in the given apps');
    assert.ok(!channel.lines.includes('  Errors:'));
  });

  test('dependencies the runner left out and its order hints are printed, as sent', () => {
    const output = new AlchemistOutputChannel('1.2.3');
    const channel = lastOutputChannel();

    output.displayResult(makeResult({
      mode: 'test',
      skippedDependencies: [
        { id: 'd1', name: 'Base App', publisher: 'Microsoft', version: '27.0.0.0', reason: 'no source' },
        { name: 'Lib', publisher: 'Me', version: '1.0.0.0', reason: 'does not compile' },
      ],
      orderHints: [{ name: 'Codeunit50100.Foo', orderHint: 'passes alone' }],
    }), 'MainApp');

    const deps = channel.lines.indexOf('  Dependencies left out, so this result is not complete:');
    assert.ok(deps > 0, 'the dependencies block is printed');
    assert.deepStrictEqual(channel.lines.slice(deps + 1, deps + 4), [
      '    Base App 27.0.0.0 (Microsoft): no source',
      '    Lib 1.0.0.0 (Me): does not compile',
      '',
    ]);
    const hints = channel.lines.indexOf('  Order hints:');
    assert.ok(hints > deps, 'the order hints block is printed');
    assert.deepStrictEqual(channel.lines.slice(hints + 1, hints + 3), ['    Codeunit50100.Foo: passes alone', '']);
  });

  test('no dependencies or order hints block without any', () => {
    const output = new AlchemistOutputChannel('1.2.3');
    const channel = lastOutputChannel();

    output.displayResult(makeResult({ mode: 'test' }), 'MainApp');
    output.displayResult(makeResult({ mode: 'test', skippedDependencies: [], orderHints: [] }), 'MainApp');

    assert.ok(!channel.lines.some(l => l.startsWith('  Dependencies left out')));
    assert.ok(!channel.lines.includes('  Order hints:'));
  });

  test('a test run with no errors prints no errors block', () => {
    const output = new AlchemistOutputChannel('1.2.3');
    const channel = lastOutputChannel();

    output.displayResult(makeResult({ mode: 'test' }), 'MainApp');

    assert.ok(!channel.lines.includes('  Errors:'));
  });

  test('a non-zero exit code does not open the panel', () => {
    const output = new AlchemistOutputChannel('1.2.3');
    const channel = lastOutputChannel();

    output.displayResult(makeResult({ exitCode: 1 }), 'Scratch.al');

    assert.deepStrictEqual(channel.showCalls, []);
  });

  test('displayResult formats passed, failed, and errored test results', () => {
    const output = new AlchemistOutputChannel('2.0.0');
    const channel = lastOutputChannel();

    output.displayResult(makeResult({
      mode: 'test',
      durationMs: 125,
      tests: [
        {
          name: 'Passes',
          status: 'passed',
          durationMs: 12,
          message: undefined,
          stackTrace: undefined,
          alSourceLine: undefined,
          alSourceColumn: undefined,
        },
        {
          name: 'Fails',
          status: 'failed',
          durationMs: undefined,
          message: 'Expected true',
          stackTrace: ' first frame \n\n second frame ',
          alSourceLine: 10,
          alSourceColumn: 4,
        },
        {
          name: 'Crashes',
          status: 'errored',
          durationMs: undefined,
          message: 'Unexpected error',
          stackTrace: undefined,
          alSourceLine: undefined,
          alSourceColumn: undefined,
        },
      ],
      summary: {
        passed: 1,
        failed: 1,
        errors: 1,
        total: 3,
      },
      exitCode: 1,
    }), 'Tests.Codeunit.al');

    assert.ok(channel.lines.includes('  ▶ Tests.Codeunit.al (test)'));
    assert.ok(channel.lines.includes('  ⏱ 125ms'));
    assert.ok(channel.lines.includes('  ✓ Passes           12ms'));
    assert.ok(channel.lines.includes('  ✗ Fails'));
    assert.ok(channel.lines.includes('    → Expected true'));
    assert.ok(channel.lines.includes('      first frame'));
    assert.ok(channel.lines.includes('      second frame'));
    assert.ok(channel.lines.includes('  ⚠ Crashes'));
    assert.ok(channel.lines.includes('    → Unexpected error'));
    assert.ok(channel.lines.includes('  Results: 1 passed, 1 failed'));
    assert.deepStrictEqual(channel.showCalls, [], 'a failing test must not open the panel');
  });

  test('a test run with timings says where the time went, after the duration', () => {
    const output = new AlchemistOutputChannel();
    const channel = lastOutputChannel();
    output.displayResult(makeResult({ mode: 'test', durationMs: 2100, timings: { compileMs: 1500, testsMs: 500, compile: 'incremental' } }), 'T.al');
    const at = channel.lines.indexOf('  ⏱ 2100ms');
    assert.ok(at >= 0);
    assert.strictEqual(channel.lines[at + 1], '  Compile 1.5 s (incremental), tests 0.5 s');
  });

  test('a test run with a seed names it under the duration and the timings', () => {
    const output = new AlchemistOutputChannel();
    const channel = lastOutputChannel();
    output.displayResult(makeResult({ mode: 'test', durationMs: 2100, seed: 42, timings: { compileMs: 1500, testsMs: 500 } }), 'T.al');
    output.displayResult(makeResult({ mode: 'test', durationMs: 7, seed: 0 }), 'T.al');
    assert.strictEqual(channel.lines[channel.lines.indexOf('  ⏱ 2100ms') + 2], '  Seed 42');
    assert.strictEqual(channel.lines[channel.lines.indexOf('  ⏱ 7ms') + 1], '  Seed 0');
  });

  test('no seed line without a seed', () => {
    const output = new AlchemistOutputChannel();
    const channel = lastOutputChannel();
    output.displayResult(makeResult({ mode: 'test', durationMs: 5 }), 'T.al');
    assert.ok(!channel.lines.some(l => l.includes('Seed')));
  });

  test('no timings line without timings, with nothing to show, or for a scratch run', () => {
    const output = new AlchemistOutputChannel();
    const channel = lastOutputChannel();
    output.displayResult(makeResult({ mode: 'test', durationMs: 5 }), 'T.al');
    output.displayResult(makeResult({ mode: 'test', durationMs: 5, timings: { testsMs: 0 } }), 'T.al');
    output.displayResult(makeResult({ mode: 'scratch', durationMs: 5, timings: { testsMs: 900 } }), 'S.al');
    for (const [i, l] of channel.lines.entries()) {
      if (l === '  ⏱ 5ms') { assert.strictEqual(channel.lines[i + 1], ''); }
    }
    assert.ok(!channel.lines.some(l => /tests 0\.9 s/i.test(l)));
  });

  test('appendLine and show delegate to the underlying channel', () => {
    const output = new AlchemistOutputChannel();
    const channel = lastOutputChannel();

    assert.strictEqual(channel.lines[0], 'ALchemist vunknown loaded');

    output.appendLine('manual diagnostic');
    output.show();

    assert.strictEqual(channel.lines[channel.lines.length - 1], 'manual diagnostic');
    assert.deepStrictEqual(channel.showCalls, [true]);
  });
});
