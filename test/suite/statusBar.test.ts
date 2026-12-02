import * as assert from 'assert';
import * as vscode from 'vscode';
import { StatusBarManager } from '../../src/output/statusBar';
import { ExecutionResult } from '../../src/runner/outputParser';

/**
 * Reach into the spy-mock StatusBarItem inside StatusBarManager.
 *
 * The manager exposes no getter for its internal `item` — these tests
 * assert against the mock by reading the private field directly. Tests
 * are unit-scoped: this is the only sanctioned way to verify the
 * tooltip composition without the real VS Code window.
 */
function getMainItem(sb: StatusBarManager): { tooltip: string | undefined; text: string } {
   
  const internal = (sb as any).item;
  return internal;
}

function makeTestResult(overrides: Partial<ExecutionResult> = {}): ExecutionResult {
  return {
    mode: 'test',
    tests: [],
    messages: [],
    stderrOutput: [],
    summary: { passed: 0, failed: 0, errors: 0, total: 0 },
    coverage: [],
    exitCode: 0,
    durationMs: 42,
    capturedValues: [],
    cached: false,
    iterations: [],
    ...overrides,
  };
}

suite('StatusBarManager: one item', () => {
  test('creates one status bar item and has no iteration stepper', () => {
    const original = vscode.window.createStatusBarItem;
    let created = 0;
    (vscode.window as any).createStatusBarItem = (...args: any[]) => {
      created++;
      return (original as any)(...args);
    };
    try {
      const sb: any = new StatusBarManager();
      sb.setRunning('test');
      sb.setResult(makeTestResult());
      sb.dispose();
      assert.strictEqual(created, 1);
      assert.strictEqual(sb.showIterationStepper, undefined);
      assert.strictEqual(sb.hideIterationStepper, undefined);
    } finally {
      (vscode.window as any).createStatusBarItem = original;
    }
  });
});

suite('StatusBarManager tooltip', () => {
  const noProtocol = (sb: StatusBarManager, when: string) => {
    const { tooltip } = getMainItem(sb);
    assert.ok(tooltip, `tooltip must be set ${when}`);
    assert.ok(!/protocol/i.test(tooltip), `no protocol text ${when}; got: ${tooltip}`);
  };

  test('never mentions a protocol: idle, running, after a result', () => {
    const sb = new StatusBarManager();
    try {
      noProtocol(sb, 'when idle');
      sb.setRunning('test');
      noProtocol(sb, 'when running tests');
      sb.setRunning('scratch-standalone');
      noProtocol(sb, 'when running scratch');
      sb.setResult(makeTestResult());
      noProtocol(sb, 'after a test result');
      sb.setResult(makeTestResult({ mode: 'scratch' }));
      noProtocol(sb, 'after a scratch result');
      sb.setResult(makeTestResult({ mode: 'scratch', exitCode: 1 }));
      noProtocol(sb, 'after a failed scratch result');
      sb.setIdle();
      noProtocol(sb, 'when idle again');
    } finally {
      sb.dispose();
    }
  });

  test('a test result keeps its duration and coverage in the tooltip', () => {
    const sb = new StatusBarManager();
    try {
      sb.setResult(makeTestResult({ durationMs: 123 }));
      const { tooltip } = getMainItem(sb);
      assert.ok(tooltip!.includes('123ms'), `got: ${tooltip}`);
      assert.ok(tooltip!.includes('Coverage:'), `got: ${tooltip}`);
    } finally {
      sb.dispose();
    }
  });

  test('setRunnerMissing shows the warning and the reason as tooltip', () => {
    const sb = new StatusBarManager();
    try {
      sb.setRunnerMissing('No AL Runner 3 was found on PATH.');
      const item = getMainItem(sb);
      assert.strictEqual(item.text, '$(warning) AL Runner missing');
      assert.strictEqual(item.tooltip, 'No AL Runner 3 was found on PATH.');
    } finally {
      sb.dispose();
    }
  });

  test('a later setRunning replaces the runner-missing state', () => {
    const sb = new StatusBarManager();
    try {
      sb.setRunnerMissing('gone');
      sb.setRunning('test');
      const item = getMainItem(sb);
      assert.ok(!item.text.includes('AL Runner missing'), `got: ${item.text}`);
      assert.notStrictEqual(item.tooltip, 'gone');
    } finally {
      sb.dispose();
    }
  });

  test('setStopping says the run stops after the current test, only while a run is on', () => {
    const sb = new StatusBarManager();
    try {
      sb.setStopping();
      assert.strictEqual(getMainItem(sb).text, '$(beaker) ALchemist', 'nothing runs: nothing to stop');
      sb.setRunning('test');
      sb.setStopping();
      assert.strictEqual(getMainItem(sb).text, '$(sync~spin) Stopping after the current test');
    } finally {
      sb.dispose();
    }
  });

  test('clearRunning ends the spinner of a run that left no result', () => {
    const sb = new StatusBarManager();
    try {
      sb.setRunning('test');
      sb.clearRunning();
      assert.strictEqual(getMainItem(sb).text, '$(beaker) ALchemist');
      sb.setRunning('test');
      sb.setStopping();
      sb.clearRunning();
      assert.strictEqual(getMainItem(sb).text, '$(beaker) ALchemist');
      sb.setStopping();
      assert.strictEqual(getMainItem(sb).text, '$(beaker) ALchemist', 'the run is over');
    } finally {
      sb.dispose();
    }
  });

  test('clearRunning keeps a result, and the runner-missing state', () => {
    const sb = new StatusBarManager();
    try {
      sb.setRunning('test');
      sb.setResult(makeTestResult());
      const text = getMainItem(sb).text;
      sb.clearRunning();
      assert.strictEqual(getMainItem(sb).text, text);
      sb.setRunnerMissing('gone');
      sb.clearRunning();
      assert.strictEqual(getMainItem(sb).text, '$(warning) AL Runner missing');
    } finally {
      sb.dispose();
    }
  });

  test('a multi-app run can still be stopped after its first result', () => {
    const sb = new StatusBarManager();
    try {
      sb.setRunning('test');
      sb.setResult(makeTestResult());
      sb.setStopping();
      assert.strictEqual(getMainItem(sb).text, '$(sync~spin) Stopping after the current test');
    } finally {
      sb.dispose();
    }
  });

  test('a later setResult replaces the runner-missing state', () => {
    const sb = new StatusBarManager();
    try {
      sb.setRunnerMissing('gone');
      sb.setResult(makeTestResult());
      const item = getMainItem(sb);
      assert.ok(!item.text.includes('AL Runner missing'), `got: ${item.text}`);
      assert.notStrictEqual(item.tooltip, 'gone');
    } finally {
      sb.dispose();
    }
  });
});
