import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { profileFilePath, readProfile, RoutineOps } from '../../src/profile/profileReader';

const FIXTURE = path.resolve(__dirname, '../../../test/fixtures/profile/record-ops.alcpuprofile');
const fixture = () => JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const byName = (list: RoutineOps[], routine: string) => list.find(r => r.routine === routine)!;

suite('profileFilePath', () => {
  test('the runner\'s \\\\?\\ form is the plain drive path', () => {
    assert.strictEqual(profileFilePath('file:////%3F/C:/ws/app/src/Lib.al'), 'C:/ws/app/src/Lib.al');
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
