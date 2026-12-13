import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ProfileStore, buildRecordOpLenses, recordOpsHover, recordOpItems } from '../../src/profile/recordOps';

const FIXTURE = path.resolve(__dirname, '../../../test/fixtures/profile/record-ops.alcpuprofile');
const LIB = 'C:/ws/app/src/Lib.al';
const TESTS = 'C:/ws/app/src/Tests.al';

/** A profile with one routine of `ops` in `file` at 0-based `line`. */
function oneRoutine(routine: string, file: string, line: number, ops: Array<[string, number]>): unknown {
  const url = `file:///${file}`;
  const nodes: any[] = [{ id: 1, callFrame: { functionName: routine, url, lineNumber: line }, children: [2], positionTicks: [{ line }] },
    { id: 2, callFrame: { functionName: 'Database (in memory)', url: '' }, isSynthetic: true, children: ops.map((_, i) => 10 + i) }];
  ops.forEach(([name, count], i) => nodes.push({ id: 10 + i, callFrame: { functionName: name, url: '' }, isSynthetic: true, hitCount: count, children: [] }));
  return { nodes };
}

suite('ProfileStore', () => {
  let dir: string;
  let log: string[];
  let store: ProfileStore;
  let changes: number;
  const write = (name: string, content: unknown) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
  };

  setup(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alchemist-recordops-'));
    log = [];
    store = new ProfileStore(line => log.push(line));
    changes = 0;
    store.onDidChange(() => { changes++; });
  });
  teardown(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('load reads the routines of a file, largest first', () => {
    store.load([FIXTURE]);
    assert.deepStrictEqual(store.routines().map(r => r.routine), ['InsertMany', 'LoopModify', 'DepRoutine', 'TempOp']);
    assert.strictEqual(changes, 1);
  });

  test('several files are joined and sorted again', () => {
    const big = write('b.alcpuprofile', oneRoutine('Big', 'C:/ws/app/src/Big.al', 3, [['Get "X"', 500]]));
    store.load([FIXTURE, big]);
    assert.deepStrictEqual(store.routines().map(r => r.routine), ['Big', 'InsertMany', 'LoopModify', 'DepRoutine', 'TempOp']);
  });

  test('a routine two files hold (two apps reach it) is one routine with the counts summed', () => {
    const a = write('1-a.alcpuprofile', oneRoutine('Shared', LIB, 3, [['Get "X"', 2], ['Modify "X"', 1]]));
    const b = write('2-b.alcpuprofile', oneRoutine('Shared', LIB, 3, [['Get "X"', 5]]));
    store.load([a, b]);
    assert.deepStrictEqual(store.routines().map(r => [r.routine, r.total, r.ops]), [
      ['Shared', 8, [{ name: 'Get "X"', count: 7 }, { name: 'Modify "X"', count: 1 }]],
    ]);
    assert.strictEqual(buildRecordOpLenses(store, LIB).length, 1);
  });

  test('forFile finds a file in any letter case and with backslashes', () => {
    store.load([FIXTURE]);
    assert.deepStrictEqual(store.forFile('c:\\WS\\app\\src\\lib.AL').map(r => r.routine), ['InsertMany', 'LoopModify', 'TempOp']);
    assert.deepStrictEqual(store.forFile(TESTS), []);
  });

  test('dropFile removes only that file\'s routines and fires once; a second drop does nothing', () => {
    store.load([FIXTURE]);
    changes = 0;
    assert.strictEqual(store.dropFile('c:\\ws\\app\\src\\Lib.al'), true);
    assert.deepStrictEqual(store.routines().map(r => r.routine), ['DepRoutine']);
    assert.strictEqual(changes, 1);
    assert.strictEqual(store.dropFile(LIB), false);
    assert.strictEqual(changes, 1);
  });

  test('a second load replaces everything', () => {
    store.load([FIXTURE]);
    store.load([write('n.alcpuprofile', oneRoutine('Only', 'C:/ws/app/src/New.al', 1, [['Get "X"', 1]]))]);
    assert.deepStrictEqual(store.routines().map(r => r.routine), ['Only']);
  });

  test('a load of no files leaves the store as it is', () => {
    store.load([FIXTURE]);
    changes = 0;
    store.load([]);
    assert.strictEqual(store.routines().length, 4);
    assert.strictEqual(changes, 0);
  });

  test('a file that is not JSON is skipped with one log line, the others load', () => {
    store.load([write('bad.alcpuprofile', 'not json'), FIXTURE]);
    assert.strictEqual(store.routines().length, 4);
    assert.strictEqual(log.length, 1);
    assert.ok(log[0].includes('bad.alcpuprofile'));
  });

  test('a missing file is skipped with one log line', () => {
    store.load([path.join(dir, 'gone.alcpuprofile'), FIXTURE]);
    assert.strictEqual(store.routines().length, 4);
    assert.strictEqual(log.length, 1);
  });

  test('a file over 50 MB is not read, with one log line', () => {
    const big = path.join(dir, 'big.alcpuprofile');
    fs.writeFileSync(big, '');
    fs.truncateSync(big, 50 * 1024 * 1024 + 1);
    store.load([big, FIXTURE]);
    assert.strictEqual(store.routines().length, 4);
    assert.strictEqual(log.length, 1);
    assert.ok(log[0].includes('50 MB'));
  });

  test('clear empties the store and fires', () => {
    store.load([FIXTURE]);
    changes = 0;
    store.clear();
    assert.deepStrictEqual(store.routines(), []);
    assert.strictEqual(changes, 1);
  });

  suite('lenses', () => {
    test('one lens per routine of the file, at its first statement, opening the list', () => {
      store.load([FIXTURE]);
      const lenses = buildRecordOpLenses(store, LIB);
      assert.deepStrictEqual(lenses.map(l => [l.range.start.line, l.command!.title]), [
        [17, '100 record operations in InsertMany'],
        [36, '21 record operations in LoopModify'],
        [60, '1 record operation in TempOp'],
      ]);
      for (const l of lenses) {
        assert.strictEqual(l.command!.command, 'alchemist.showRecordOperations');
        assert.strictEqual(l.command!.tooltip, 'Counted in the last profile run, for the whole routine.');
      }
    });

    test('no lens in a file without routines, or with an empty store', () => {
      store.load([FIXTURE]);
      assert.deepStrictEqual(buildRecordOpLenses(store, TESTS), []);
      assert.deepStrictEqual(buildRecordOpLenses(new ProfileStore(() => {}), LIB), []);
    });
  });

  suite('hover', () => {
    const text = (h: any) => h.contents.map((c: any) => c.value).join('');

    test('on the first statement and on every line that ran, it names the routine, its operations and both notes', () => {
      store.load([FIXTURE]);
      for (const line of [17, 18, 21]) {
        const t = text(recordOpsHover(store, LIB, line));
        assert.ok(t.includes('Record operations of '), t);
        assert.ok(t.includes('InsertMany'), t);
        assert.ok(t.includes('last profile run'), t);
        assert.ok(t.includes('100  Insert "Prof Item"'), t);
        assert.ok(t.includes('On Business Central each of these is a database call.'), t);
        assert.ok(t.includes('The counts are for the whole routine: AL Runner does not say which line made them.'), t);
      }
    });

    test('counts are padded to one width', () => {
      store.load([FIXTURE]);
      const t = text(recordOpsHover(store, LIB, 36));
      assert.ok(t.includes('10  Modify "Prof Item"'), t);
      assert.ok(t.includes(' 1  FindSet "Prof Item"'), t);
    });

    test('no hover on a line no routine ran, nor in a file with no routine', () => {
      store.load([FIXTURE]);
      assert.strictEqual(recordOpsHover(store, LIB, 5), undefined);
      assert.strictEqual(recordOpsHover(store, TESTS, 17), undefined);
    });

    test('at most 50 rows, then how many more', () => {
      const ops: Array<[string, number]> = Array.from({ length: 53 }, (_, i) => [`Get "T${i}"`, 100 - i]);
      store.load([write('m.alcpuprofile', oneRoutine('Many', LIB, 4, ops))]);
      const t = text(recordOpsHover(store, LIB, 4));
      assert.ok(t.includes('Get "T49"'), t);
      assert.ok(!t.includes('Get "T50"'), t);
      assert.ok(t.includes('and 3 more'), t);
    });
  });

  suite('list rows', () => {
    test('one row per routine and operation, most frequent first, with the place of the routine', () => {
      store.load([FIXTURE]);
      const rows = recordOpItems(store);
      assert.deepStrictEqual(rows.map(r => r.label), [
        '100  Insert "Prof Item"', '10  Modify "Prof Item"', '10  Next "Prof Item"', '2  Get "Dep Item"',
        '1  FindSet "Prof Item"', '1  Insert "Prof Item" (temporary)',
      ]);
      assert.strictEqual(rows[0].description, 'InsertMany');
      assert.strictEqual(rows[0].detail, 'Lib.al:18');
      assert.strictEqual(rows[0].file, LIB);
      assert.strictEqual(rows[0].line, 17);
    });

    test('a routine outside the workspace files says so', () => {
      store.load([FIXTURE]);
      const row = recordOpItems(store).find(r => r.description === 'DepRoutine')!;
      assert.strictEqual(row.detail, 'not in a file of this workspace');
      assert.strictEqual(row.file, undefined);
    });

    test('no rows with an empty store', () => {
      assert.deepStrictEqual(recordOpItems(store), []);
    });
  });
});
