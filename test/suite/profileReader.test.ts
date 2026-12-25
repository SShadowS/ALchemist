import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { profileFilePath, readLineOps, readProfile, RoutineOps } from '../../src/profile/profileReader';

const FIXTURE = path.resolve(__dirname, '../../../test/fixtures/profile/record-ops.alcpuprofile');
const fixture = () => JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const byName = (list: RoutineOps[], routine: string) => list.find(r => r.routine === routine)!;

suite('profileFilePath', () => {
  test('the runner\'s \\\\?\\ form is the plain drive path', () => {
    assert.strictEqual(profileFilePath('file:////%3F/C:/ws/app/src/Lib.al'), 'C:/ws/app/src/Lib.al');
  });

  test('the runner\'s \\\\?\\UNC\\ form is the path of the network share', () => {
    assert.strictEqual(profileFilePath('file:////%3F/UNC/server/share/app/T.al'), '//server/share/app/T.al');
    assert.strictEqual(profileFilePath('file:////%3F/C:/UNC/a.al'), 'C:/UNC/a.al');
  });

  test('percent escapes are decoded', () => {
    assert.strictEqual(profileFilePath('file:////%3F/C:/my%20ws/a.al'), 'C:/my ws/a.al');
    assert.strictEqual(profileFilePath('file:////%3F/C:/b%C3%A6r/a.al'), 'C:/b\u00e6r/a.al');
  });

  test('an ordinary drive url loses its leading slash; a POSIX path keeps it', () => {
    assert.strictEqual(profileFilePath('file:///C:/a/b.al'), 'C:/a/b.al');
    assert.strictEqual(profileFilePath('file:///home/u/a.al'), '/home/u/a.al');
  });

  test('anything that is not a file url is undefined', () => {
    assert.strictEqual(profileFilePath('al-preview://allang/Codeunit/50402/Codeunit_50402.dal'), undefined);
    assert.strictEqual(profileFilePath(''), undefined);
    assert.strictEqual(profileFilePath('not a url'), undefined);
  });
});

suite('readProfile', () => {
  test('InsertMany comes first: 100 Inserts merged from 2 call paths, at its first statement in Lib.al', () => {
    const list = readProfile(fixture());
    assert.strictEqual(list[0].routine, 'InsertMany');
    assert.strictEqual(list[0].total, 100);
    assert.deepStrictEqual(list[0].ops, [{ name: 'Insert "Prof Item"', count: 100 }]);
    assert.strictEqual(list[0].line, 17);
    assert.strictEqual(list[0].file, 'C:/ws/app/src/Lib.al');
    assert.strictEqual(list[0].objectType, 'CodeUnit');
    assert.strictEqual(list[0].objectName, 'Lib');
  });

  test('LoopModify: 21 in all, a tie of counts goes by name, so Modify before Next, then FindSet', () => {
    const r = byName(readProfile(fixture()), 'LoopModify');
    assert.strictEqual(r.total, 21);
    assert.deepStrictEqual(r.ops, [
      { name: 'Modify "Prof Item"', count: 10 },
      { name: 'Next "Prof Item"', count: 10 },
      { name: 'FindSet "Prof Item"', count: 1 },
    ]);
  });

  test('lines are the routine\'s positionTicks lines, 0-based as the file has them', () => {
    const r = byName(readProfile(fixture()), 'LoopModify');
    assert.ok(r.lines.includes(36) && r.lines.includes(40));
    assert.deepStrictEqual([...byName(readProfile(fixture()), 'InsertMany').lines].sort((a, b) => a - b), [17, 18, 19, 20, 21]);
  });

  test('a temporary Insert keeps its name as written, apart from the ordinary Insert', () => {
    const r = byName(readProfile(fixture()), 'TempOp');
    assert.deepStrictEqual(r.ops, [{ name: 'Insert "Prof Item" (temporary)', count: 1 }]);
  });

  test('a routine with an al-preview url (hand-made node, no real run seen) has no file and is still listed', () => {
    const r = byName(readProfile(fixture()), 'DepRoutine');
    assert.strictEqual(r.file, undefined);
    assert.deepStrictEqual(r.ops, [{ name: 'Get "Dep Item"', count: 2 }]);
  });

  test('only routines with record operations: no test method, test codeunit or root node', () => {
    assert.deepStrictEqual(readProfile(fixture()).map(r => r.routine), ['InsertMany', 'LoopModify', 'DepRoutine', 'TempOp']);
  });

  test('a shape it does not know gives an empty list, never a throw', () => {
    for (const json of [{}, null, undefined, 'x', 42, { nodes: 'x' }, { nodes: [null, 1, 'a'] }]) {
      assert.deepStrictEqual(readProfile(json), []);
    }
  });

  test('a broken node is skipped and the good routines stay', () => {
    const json = fixture();
    json.nodes.push({ id: 200, children: [201] }, { id: 201, isSynthetic: true, children: [202] }, { id: 202, isSynthetic: true, hitCount: 5 });
    json.nodes.push({ id: 300, callFrame: null, children: 'x' });
    const list = readProfile(json);
    assert.deepStrictEqual(list.map(r => r.routine), ['InsertMany', 'LoopModify', 'DepRoutine', 'TempOp']);
  });
});

suite('readLineOps', () => {
  const LIB = 'C:/ws/app/src/Lib.al';
  /** An entry of `alRunner.recordOperations` as AL Runner PR 10782 writes it; `line` is 0-based. */
  const entry = (line: number, operation: string, count: number, more: object = {}) =>
    ({ file: LIB, line, column: 8, operation, tableName: 'Chk Line', temporary: false, count, filters: [], test: null, ...more });
  const profile = (...recordOperations: unknown[]) => ({ nodes: [], alRunner: { recordOperations } });

  test('one line per statement, 0-based, operations named as the tree names them, largest first', () => {
    const lines = readLineOps([profile(entry(50, 'Next', 5), entry(49, 'FindSet', 1), entry(147, 'Insert', 3, { temporary: true }))]);
    assert.deepStrictEqual(lines, [
      { file: LIB, line: 50, ops: [{ name: 'Next "Chk Line"', count: 5 }], total: 5 },
      { file: LIB, line: 147, ops: [{ name: 'Insert "Chk Line" (temporary)', count: 3 }], total: 3 },
      { file: LIB, line: 49, ops: [{ name: 'FindSet "Chk Line"', count: 1 }], total: 1 },
    ]);
  });

  test('entries that differ only in filter values or test are one operation with the counts summed', () => {
    const even = { filters: [{ field: { id: 2, name: 'Category' }, filter: 'EVEN', group: 0 }] };
    const odd = { filters: [{ field: { id: 2, name: 'Category' }, filter: 'ODD', group: 0 }] };
    const lines = readLineOps([profile(entry(78, 'Count', 1, even), entry(78, 'Count', 1, odd))]);
    assert.deepStrictEqual(lines, [{ file: LIB, line: 78, ops: [{ name: 'Count "Chk Line"', count: 2 }], total: 2 }]);
  });

  test('two operations of one line are both listed, largest first; a tie goes by name', () => {
    const lines = readLineOps([profile(entry(115, 'ModifyAll', 1), entry(115, 'Modify', 3), entry(115, 'IsEmpty', 1))]);
    assert.deepStrictEqual(lines[0].ops.map(o => [o.name, o.count]),
      [['Modify "Chk Line"', 3], ['IsEmpty "Chk Line"', 1], ['ModifyAll "Chk Line"', 1]]);
    assert.strictEqual(lines[0].total, 5);
  });

  test('the \\\\?\\ form of a path, either slash direction, is the plain drive path', () => {
    const lines = readLineOps([profile(entry(3, 'Get', 1, { file: '//?/C:/ws/app/src/Lib.al' }), entry(3, 'Get', 1, { file: '\\\\?\\C:\\ws\\app\\src\\Lib.al' }))]);
    assert.deepStrictEqual(lines.map(l => l.file), ['C:/ws/app/src/Lib.al', 'C:\\ws\\app\\src\\Lib.al']);
  });

  test('the \\\\?\\UNC\\ form, either slash direction, is the path of the network share', () => {
    const lines = readLineOps([profile(entry(3, 'Get', 1, { file: '//?/UNC/server/share/app/Lib.al' }), entry(3, 'Get', 1, { file: '\\\\?\\UNC\\server\\share\\app\\Lib.al' }))]);
    assert.deepStrictEqual(lines.map(l => l.file), ['//server/share/app/Lib.al', '\\\\server\\share\\app\\Lib.al']);
  });

  test('the files of one run are summed', () => {
    const lines = readLineOps([profile(entry(3, 'Get', 2)), profile(entry(3, 'Get', 5))]);
    assert.deepStrictEqual(lines, [{ file: LIB, line: 3, ops: [{ name: 'Get "Chk Line"', count: 7 }], total: 7 }]);
  });

  test('an entry with no file (the test runner, a dependency) or a field of another type is skipped, the rest stay', () => {
    const lines = readLineOps([profile(
      entry(3, 'Get', 1, { file: null }), entry(4, 'Get', 1, { line: '4' }), entry(5, 'Get', 1, { count: null }),
      entry(6, 'Get', 1, { operation: 7 }), entry(7, 'Get', 1, { tableName: undefined }), entry(-1, 'Get', 1),
      null, 'x', entry(8, 'Get', 1, { temporary: undefined }), entry(0, 'Get', 1),
    )]);
    assert.deepStrictEqual(lines, [{ file: LIB, line: 0, ops: [{ name: 'Get "Chk Line"', count: 1 }], total: 1 }]);
  });

  test('a profile without the list (a runner before the feature) gives no lines, never a throw', () => {
    for (const json of [fixture(), null, 7, {}, { alRunner: null }, { alRunner: { recordOperations: 'x' } }]) {
      assert.deepStrictEqual(readLineOps([json]), []);
    }
  });
});
