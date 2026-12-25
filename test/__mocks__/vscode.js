// Minimal vscode mock for unit tests run outside the VS Code host

class MockTestItemCollection {
  constructor() { this._items = new Map(); }
  add(item) { this._items.set(item.id, item); }
  replace(items) { this._items.clear(); for (const item of items) { this._items.set(item.id, item); } }
  delete(id) { this._items.delete(id); }
  get size() { return this._items.size; }
  forEach(cb) { this._items.forEach(cb); }
}

function createMockTestItem(id, label, uri) {
  return { id, label, uri, children: new MockTestItemCollection(), range: undefined };
}

/**
 * Spy-friendly TestRun. Records every call so unit tests can assert on
 * order, arguments, and per-method counts. Used by streaming/v2 tests.
 */
class MockTestRun {
  constructor(request) {
    this.request = request;
    this.passedCalls = [];
    this.failedCalls = [];
    this.erroredCalls = [];
    this.skippedCalls = [];
    this.coverageCalls = [];
    this.outputCalls = [];
    this.ended = false;
    // `cancel()` is the stop button of Test Results.
    const cts = new module.exports.CancellationTokenSource();
    this.token = cts.token;
    this.cancel = () => cts.cancel();
  }
  appendOutput(output, location, item) { this.outputCalls.push({ output, item }); }
  passed(item, duration) { this.passedCalls.push({ item, duration }); }
  failed(item, message, duration) { this.failedCalls.push({ item, message, duration }); }
  errored(item, message, duration) { this.erroredCalls.push({ item, message, duration }); }
  skipped(item) { this.skippedCalls.push({ item }); }
  addCoverage(fc) { this.coverageCalls.push(fc); }
  end() { this.ended = true; }
}

/**
 * Mock controller. Exposes `__lastRunProfile` (the default Run profile), `__runProfiles`, and
 * `__lastTestRun` so tests can drive the run-profile callback directly
 * and observe the resulting TestRun without resorting to deeper hacks.
 */
function createMockTestController(id, label) {
  const controller = {
    id,
    label,
    items: new MockTestItemCollection(),
    __runProfiles: [],
    __lastRunProfile: undefined,
    __lastTestRun: undefined,
    createRunProfile(profileLabel, kind, runHandler, isDefault) {
      const profile = {
        label: profileLabel,
        kind,
        runHandler,
        isDefault,
        // No loadDetailedCoverage key: VS Code's profile has none until it is assigned.
      };
      controller.__runProfiles.push(profile);
      // Tests read __lastRunProfile as the default Run profile; __runProfiles has every profile.
      if (kind === module.exports.TestRunProfileKind.Run && isDefault) {
        controller.__lastRunProfile = profile;
      }
      return profile;
    },
    createTestItem: createMockTestItem,
    createTestRun(request) {
      const run = new MockTestRun(request);
      controller.__lastTestRun = run;
      return run;
    },
    dispose() {},
  };
  return controller;
}

/**
 * Minimal MarkdownString mock — appendMarkdown / appendCodeblock noop-record.
 */
class MockMarkdownString {
  constructor(value) {
    this.value = value || '';
    this.isTrusted = false;
  }
  appendMarkdown(s) { this.value += s; return this; }
  appendText(s) { this.value += s; return this; }
  appendCodeblock(s, _lang) { this.value += s; return this; }
}

/**
 * Spy-friendly TextEditorDecorationType. The DecorationManager stores
 * each instance and calls editor.setDecorations(type, options); tests
 * can match by reference identity.
 */
class MockTextEditorDecorationType {
  constructor(options) {
    this.options = options;
    this.disposed = false;
  }
  dispose() { this.disposed = true; }
}

/**
 * Spy-friendly StatusBarItem. Records the most-recent text/tooltip/command
 * assignments so tests can assert on observable side-effects without
 * driving the real VS Code window. show()/hide() are no-ops; dispose()
 * sets a flag so leak-checks can verify the manager cleaned up.
 */
class MockStatusBarItem {
  constructor(alignment, priority) {
    this.alignment = alignment;
    this.priority = priority;
    this.text = '';
    this.tooltip = undefined;
    this.command = undefined;
    this.color = undefined;
    this.backgroundColor = undefined;
    this.shown = false;
    this.disposed = false;
  }
  show() { this.shown = true; }
  hide() { this.shown = false; }
  dispose() { this.disposed = true; }
}

/**
 * Spy-friendly OutputChannel. It retains appended lines and records clear,
 * show, and dispose calls for output formatting tests.
 */
class MockOutputChannel {
  constructor(name) {
    this.name = name;
    this.lines = [];
    this.calls = [];
    this.clearCalls = 0;
    this.showCalls = [];
    this.disposed = false;
  }
  appendLine(value) {
    this.lines.push(value);
    this.calls.push({ method: 'appendLine', value });
  }
  clear() {
    this.clearCalls++;
    this.lines = [];
    this.calls.push({ method: 'clear' });
  }
  show(preserveFocus) {
    this.showCalls.push(preserveFocus);
    this.calls.push({ method: 'show', value: preserveFocus });
  }
  dispose() {
    this.disposed = true;
    this.calls.push({ method: 'dispose' });
  }
}

module.exports = {
  workspace: {
    openTextDocument: async () => ({}),
    applyEdit: async () => true,
    workspaceFolders: [],
    getConfiguration: (_section) => ({
      get: (_key, defaultValue) => defaultValue,
    }),
  },
  window: {
    __outputChannels: [],
    createOutputChannel: (name) => {
      const channel = new MockOutputChannel(name);
      module.exports.window.__outputChannels.push(channel);
      return channel;
    },
    showTextDocument: async () => ({}),
    showWarningMessage: () => {},
    showInformationMessage: () => {},
    showErrorMessage: () => {},
    showSaveDialog: async () => undefined,
    showQuickPick: async () => undefined,
    setStatusBarMessage: () => ({ dispose() {} }),
    activeTextEditor: undefined,
    visibleTextEditors: [],
    createTextEditorDecorationType: (options) => new MockTextEditorDecorationType(options),
    createStatusBarItem: (alignment, priority) => new MockStatusBarItem(alignment, priority),
    // `webview.__post(msg)` delivers a message as the page would.
    createWebviewPanel: (viewType, title, _column, options) => {
      const webview = {
        html: '',
        options,
        __post: () => {},
        // What the extension sent to the page.
        __sent: [],
        postMessage: async (msg) => { webview.__sent.push(msg); return true; },
        onDidReceiveMessage: (cb) => { webview.__post = cb; return { dispose() {} }; },
      };
      const closed = [];
      return {
        viewType, title, webview, reveal() {},
        onDidDispose: (cb) => { closed.push(cb); return { dispose() {} }; },
        dispose() { closed.splice(0).forEach(cb => cb()); },
      };
    },
  },
  ViewColumn: { Beside: -2 },
  commands: {
    executeCommand: async () => {},
  },
  tests: {
    createTestController: (id, label) => createMockTestController(id, label),
  },
  TestRunProfileKind: { Run: 1, Debug: 2, Coverage: 3 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  TestMessage: class TestMessage {
    constructor(message) { this.message = message; }
  },
  TestMessageStackFrame: class TestMessageStackFrame {
    constructor(label, uri, position) {
      this.label = label;
      this.uri = uri;
      this.position = position;
    }
  },
  TestRunRequest: class TestRunRequest {
    constructor(include, exclude, profile) {
      this.include = include;
      this.exclude = exclude;
      this.profile = profile;
    }
  },
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  CancellationTokenSource: class CancellationTokenSource {
    constructor() {
      this._listeners = [];
      this.token = {
        isCancellationRequested: false,
        onCancellationRequested: (cb) => {
          this._listeners.push(cb);
          return { dispose: () => { this._listeners = this._listeners.filter(l => l !== cb); } };
        },
      };
    }
    cancel() {
      if (this.token.isCancellationRequested) return;
      this.token.isCancellationRequested = true;
      const listeners = this._listeners.slice();
      this._listeners = [];
      for (const cb of listeners) {
        try { cb(); } catch { /* noop */ }
      }
    }
    dispose() { this._listeners = []; }
  },
  EventEmitter: class EventEmitter {
    constructor() { this._listeners = []; }
    get event() { return (listener) => { this._listeners.push(listener); return { dispose: () => {} }; }; }
    fire(data) { this._listeners.forEach(l => l(data)); }
    dispose() { this._listeners = []; }
  },
  WorkspaceEdit: class WorkspaceEdit {
    delete() {}
    insert() {}
  },
  Position: class Position {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  },
  Range: class Range {
    constructor(startOrLine, endOrChar, endLine, endChar) {
      if (typeof startOrLine === 'number') {
        // 4-argument form: (startLine, startChar, endLine, endChar)
        this.start = { line: startOrLine, character: endOrChar };
        this.end = { line: endLine, character: endChar };
      } else {
        // 2-argument form: (startPosition, endPosition)
        this.start = startOrLine;
        this.end = endOrChar;
      }
    }
  },
  Location: class Location {
    constructor(uri, rangeOrPosition) {
      this.uri = uri;
      if (rangeOrPosition && Object.prototype.hasOwnProperty.call(rangeOrPosition, 'start')) {
        this.range = rangeOrPosition;
      } else {
        this.range = { start: rangeOrPosition, end: rangeOrPosition };
      }
    }
  },
  CodeLens: class CodeLens {
    constructor(range, command) {
      this.range = range;
      this.command = command;
    }
  },
  MarkdownString: MockMarkdownString,
  Hover: class Hover {
    constructor(contents, range) {
      this.contents = Array.isArray(contents) ? contents : [contents];
      this.range = range;
    }
  },
  ThemeColor: class ThemeColor {
    constructor(id) { this.id = id; }
  },
  languages: {
    registerCodeLensProvider: () => ({ dispose: () => {} }),
    createDiagnosticCollection: () => ({ set: () => {}, clear: () => {}, dispose: () => {} }),
  },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Diagnostic: class Diagnostic {
    constructor(range, message, severity) {
      this.range = range;
      this.message = message;
      this.severity = severity;
    }
  },
  Uri: {
    file: (path) => ({
      fsPath: path,
      toString: () => `file://${path.replace(/\\/g, '/')}`,
    }),
  },
  TestCoverageCount: class TestCoverageCount {
    constructor(covered, total) {
      this.covered = covered;
      this.total = total;
    }
  },
  FileCoverage: class FileCoverage {
    constructor(uri, statementCoverage, branchCoverage, declarationCoverage, includesTests) {
      this.uri = uri;
      this.statementCoverage = statementCoverage;
      this.branchCoverage = branchCoverage;
      this.declarationCoverage = declarationCoverage;
      this.includesTests = includesTests;
    }
    /**
     * Mirror of vscode.FileCoverage.fromDetails (VS Code 1.88+):
     * derive statement totals from a detail array.
     *   - total   = details.length
     *   - covered = details where executed > 0 (or === true)
     * branchCoverage / declarationCoverage are left undefined; this matches
     * what the public factory does for callers that supply only statement
     * details.
     */
    static fromDetails(uri, details) {
      const total = details.length;
      const covered = details.filter(d => {
        const e = d.executed;
        return typeof e === 'number' ? e > 0 : !!e;
      }).length;
      // Lazy-grab TestCoverageCount from module.exports so the same class
      // identity is used as the rest of the mock.
      const TCC = module.exports.TestCoverageCount;
      return new module.exports.FileCoverage(uri, new TCC(covered, total), undefined, undefined);
    }
  },
  StatementCoverage: class StatementCoverage {
    constructor(executed, location, branches) {
      this.executed = executed;
      this.location = location;
      this.branches = branches ?? [];
    }
  },
  DebugAdapterExecutable: class DebugAdapterExecutable {
    constructor(command, args, options) {
      this.command = command;
      this.args = args;
      this.options = options;
    }
  },
  debug: {
    registeredFactories: [],
    startDebuggingCalls: [],
    registerDebugAdapterDescriptorFactory(type, factory) {
      module.exports.debug.registeredFactories.push({ type, factory });
      return { dispose() {} };
    },
    async startDebugging(folder, config) {
      module.exports.debug.startDebuggingCalls.push({ folder, config });
      return true;
    },
  },
};
