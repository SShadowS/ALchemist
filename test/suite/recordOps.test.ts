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

  test('a file on a network share is found by the path the editor has', () => {
    const nodes = (oneRoutine('Shared', 'x', 3, [['Get "X"', 2]]) as { nodes: any[] }).nodes;
    nodes[0].callFrame.url = 'file:////%3F/UNC/server/share/app/T.al';
    const entry = { file: '\\\\?\\UNC\\server\\share\\app\\T.al', line: 5, operation: 'Get', tableName: 'X', temporary: false, count: 2 };
    store.load([write('unc.alcpuprofile', { nodes, alRunner: { recordOperations: [entry] } })]);
    assert.deepStrictEqual(store.forFile('\\\\server\\share\\app\\T.al').map(r => r.routine), ['Shared']);
    assert.strictEqual(store.linesOf('\\\\Server\\share\\app\\T.al').length, 1);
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

  test('a file edited while the profile run was on gets no routines or lines: they are of the text before the edit', () => {
    store.begin();
    assert.strictEqual(store.dropFile('c:\\ws\\app\\src\\Lib.al'), false);
    store.load([FIXTURE]);
    assert.deepStrictEqual(store.forFile(LIB), []);
    assert.deepStrictEqual(store.linesOf(LIB), []);
    assert.deepStrictEqual(store.routines().map(r => r.routine), ['DepRoutine']);
  });

  test('the next profile run lists an edited file again, also after Clear Results in between', () => {
    store.load([FIXTURE]);
    store.dropFile(LIB);
    store.clear();
    store.load([FIXTURE]);
    assert.deepStrictEqual(store.forFile(LIB), [], 'clear is not a new run');
    store.begin();
    assert.strictEqual(store.routines().length, 0);
    store.load([FIXTURE]);
    assert.strictEqual(store.forFile(LIB).length, 3);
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
        assert.strictEqual(l.command!.tooltip, 'Counted in the last profile run, for the whole routine. Operations on temporary records are counted too.');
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
        assert.ok(t.includes('On Business Central each of these is a database call, except those on a temporary record.'), t);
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

  suite('per line, from a runner that lists the record operations', () => {
    const text = (h: any) => h.contents.map((c: any) => c.value).join('');
    const entry = (file: string | null, line: number, operation: string, count: number) =>
      ({ file, line, operation, tableName: 'Chk Line', temporary: false, count });
    /** Loop at 0-based line 3 of Lib.al: FindSet on line 5, Modify on line 7, Next on line 6; and a Get in Other.al. */
    const listed = () => write('l.alcpuprofile', {
      ...(oneRoutine('Loop', LIB, 3, [['FindSet "Chk Line"', 1], ['Modify "Chk Line"', 4], ['Next "Chk Line"', 4]]) as object),
      alRunner: { recordOperations: [entry(LIB, 5, 'FindSet', 1), entry(LIB, 7, 'Modify', 4), entry(LIB, 6, 'Next', 4),
        entry('C:/ws/app/src/Other.al', 1, 'Get', 9), entry(null, 100, 'Get', 50)] },
    });

    test('the hover of a line names that line\'s operations and not the routine\'s', () => {
      store.load([listed()]);
      const t = text(recordOpsHover(store, 'c:\\ws\\app\\src\\lib.al', 7));
      assert.ok(t.includes('Record operations of this line, last profile run'), t);
      assert.ok(t.includes('4  Modify "Chk Line"'), t);
      assert.ok(!t.includes('FindSet'), t);
      assert.ok(t.includes('On Business Central each of these is a database call, except those on a temporary record.'), t);
      assert.ok(!t.includes('whole routine'), t);
    });

    test('a line of that file without an operation has no hover, the routine\'s first statement included', () => {
      store.load([listed()]);
      assert.strictEqual(recordOpsHover(store, LIB, 3), undefined);
      assert.strictEqual(recordOpsHover(store, LIB, 4), undefined);
    });

    test('the lens stays one per routine', () => {
      store.load([listed()]);
      assert.deepStrictEqual(buildRecordOpLenses(store, LIB).map(l => [l.range.start.line, l.command!.title]),
        [[3, '9 record operations in Loop']]);
    });

    test('the list has one row per line and operation that jumps to the line; a routine without listed lines keeps its rows', () => {
      const dep = write('d.alcpuprofile', oneRoutine('Dep', 'C:/ws/app/src/Dep.al', 1, [['Get "X"', 2]]));
      store.load([listed(), dep]);
      assert.deepStrictEqual(recordOpItems(store).map(r => [r.label, r.description, r.detail, r.line]), [
        ['9  Get "Chk Line"', undefined, 'Other.al:2', 1],
        ['4  Next "Chk Line"', undefined, 'Lib.al:7', 6],
        ['4  Modify "Chk Line"', undefined, 'Lib.al:8', 7],
        ['2  Get "X"', 'Dep', 'Dep.al:2', 1],
        ['1  FindSet "Chk Line"', undefined, 'Lib.al:6', 5],
      ]);
    });

    test('dropFile and clear drop the lines too', () => {
      store.load([listed()]);
      store.dropFile(LIB);
      assert.strictEqual(recordOpsHover(store, LIB, 7), undefined);
      assert.ok(recordOpsHover(store, 'C:/ws/app/src/Other.al', 1));
      store.clear();
      assert.strictEqual(recordOpsHover(store, 'C:/ws/app/src/Other.al', 1), undefined);
    });

    test('a file with only lines (no routine in the tree) still counts as changed by dropFile', () => {
      store.load([listed()]);
      assert.strictEqual(store.dropFile('C:/ws/app/src/Other.al'), true);
    });
  });
});
