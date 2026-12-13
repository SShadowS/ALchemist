import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { parseCompileErrors, showCompileErrors, showScratchCompileErrors } from '../../src/output/compileProblems';

const cwd = path.resolve('work');
/** The runner runs in `cwd`. */
const parse = (entries: any) => parseCompileErrors(entries, cwd);

suite('parseCompileErrors', () => {
  test('reads file, line, column and message of each error', () => {
    const errors = parse([{
      file: 'bad/src/Broken.al',
      errors: [
        'bad/src/Broken.al(6,13): error: expected an expression, found `;`',
        'bad/src/Broken.al(9,1): error AL0118: The name \'x\' does not exist',
      ],
    }]);
    assert.deepStrictEqual(errors, [
      { file: path.join(cwd, 'bad', 'src', 'Broken.al'), line: 6, column: 13, message: 'expected an expression, found `;`' },
      { file: path.join(cwd, 'bad', 'src', 'Broken.al'), line: 9, column: 1, code: 'AL0118', message: 'The name \'x\' does not exist' },
    ]);
  });

  test('keeps an absolute file as it is', () => {
    const file = path.resolve('elsewhere', 'A.al');
    assert.strictEqual(parse([{ file, errors: [`${file}(1,2): error: no`] }])[0].file, file);
  });

  test('an absolute file with forward slashes is kept whatever cwd is (absoluteCompilationErrorFiles)', () => {
    const file = path.resolve('x', 'wiring', 'Broken.al');
    const wire = file.replace(/\\/g, '/');
    for (const dir of [cwd, path.resolve('other')]) {
      assert.strictEqual(parseCompileErrors([{ file: wire, errors: [`${wire}(5,17): error: no`] }], dir)[0].file, file);
    }
  });

  test('a relative file resolves against the folder the runner runs in', () => {
    assert.strictEqual(parse([{ file: 'wiring/Broken.al', errors: ['wiring/Broken.al(5,17): error: no'] }])[0].file, path.join(cwd, 'wiring', 'Broken.al'));
  });

  test('a text without a position lands on line 1 with the whole text', () => {
    assert.deepStrictEqual(parse([{ file: 'A.al', errors: ['something else'] }]), [
      { file: path.join(cwd, 'A.al'), line: 1, column: 1, message: 'something else' },
    ]);
  });

  test('a parenthesis in the message does not move the position', () => {
    const [error] = parse([{ file: 'A.al', errors: ['A.al(3,4): error: f(1,2): error: inner'] }]);
    assert.deepStrictEqual([error.line, error.column, error.message], [3, 4, 'f(1,2): error: inner']);
  });

  test('no entries, a missing list and a malformed entry give no errors', () => {
    assert.deepStrictEqual(parse(undefined), []);
    assert.deepStrictEqual(parse([]), []);
    assert.deepStrictEqual(parse([{ file: 'A.al' }, null]), []);
  });
});

suite('showCompileErrors', () => {
  test('sets the diagnostics of each file, zero-based, as errors from AL Runner', () => {
    const set: Array<{ file: string; diagnostics: vscode.Diagnostic[] }> = [];
    const collection = { set: (uri: vscode.Uri, diagnostics: vscode.Diagnostic[]) => { set.push({ file: uri.fsPath, diagnostics }); } };
    showCompileErrors(collection, [
      { file: 'A.al', line: 6, column: 13, message: 'first' },
      { file: 'B.al', line: 1, column: 1, message: 'other', code: 'AL0118' },
      { file: 'A.al', line: 7, column: 2, message: 'second' },
    ]);
    assert.deepStrictEqual(set.map(s => [s.file, s.diagnostics.map(d => d.message)]), [
      ['A.al', ['first', 'second']],
      ['B.al', ['other']],
    ]);
    const first = set[0].diagnostics[0];
    assert.deepStrictEqual([first.range.start.line, first.range.start.character], [5, 12]);
    assert.strictEqual(first.severity, vscode.DiagnosticSeverity.Error);
    assert.strictEqual(first.source, 'AL Runner');
    assert.strictEqual(set[1].diagnostics[0].code, 'AL0118');
  });

  test('no errors sets nothing', () => {
    showCompileErrors({ set: () => assert.fail('set') }, []);
  });
});

suite('showScratchCompileErrors', () => {
  const scratch = path.resolve('scratch', 'scratch1.al');
  const sink = () => {
    const log: string[] = [];
    return { log, collection: {
      set: (uri: vscode.Uri, diagnostics: vscode.Diagnostic[]) => { log.push(`set ${uri.fsPath} ${diagnostics.length}`); },
      delete: (uri: vscode.Uri) => { log.push(`delete ${uri.fsPath}`); },
    } };
  };

  test('a result without errors removes the scratch file\'s entry', () => {
    const { log, collection } = sink();
    showScratchCompileErrors(collection, scratch, {});
    assert.deepStrictEqual(log, [`delete ${scratch}`]);
  });

  test('a result with errors sets them after removing the old entry', () => {
    const { log, collection } = sink();
    showScratchCompileErrors(collection, scratch, { compileErrors: [{ file: scratch, line: 7, column: 23, message: 'no' }] });
    assert.deepStrictEqual(log, [`delete ${scratch}`, `set ${scratch} 1`]);
  });
});
