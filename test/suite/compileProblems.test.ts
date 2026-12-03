import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { parseCompileErrors, showCompileErrors } from '../../src/output/compileProblems';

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
