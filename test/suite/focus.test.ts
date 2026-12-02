import * as assert from 'assert';
import * as path from 'path';
import { testAtCursor, pickFocusedTest, focusChoices } from '../../src/editor/focus';

const FILE = path.resolve('/ws/src/Tests.al');
const OTHER = path.resolve('/ws/src/Other.al');

suite('focus: testAtCursor', () => {
  const tests = [
    { id: 'a', file: FILE, line: 4 },
    { id: 'b', file: FILE, line: 12 },
    { id: 'c', file: OTHER, line: 2 },
  ];

  test('the test whose [Test] line is the last at or above the cursor', () => {
    assert.strictEqual(testAtCursor(tests, FILE, 4)?.id, 'a');
    assert.strictEqual(testAtCursor(tests, FILE, 11)?.id, 'a');
    assert.strictEqual(testAtCursor(tests, FILE, 12)?.id, 'b');
    assert.strictEqual(testAtCursor(tests, FILE, 400)?.id, 'b');
  });

  test('the order of the list does not matter', () => {
    assert.strictEqual(testAtCursor([...tests].reverse(), FILE, 30)?.id, 'b');
  });

  test('undefined above the first test', () => {
    assert.strictEqual(testAtCursor(tests, FILE, 3), undefined);
  });

  test('undefined for a file with no tests', () => {
    assert.strictEqual(testAtCursor(tests, path.resolve('/ws/src/Lib.al'), 50), undefined);
  });

  test('a test of another file is never picked', () => {
    assert.strictEqual(testAtCursor(tests, OTHER, 20)?.id, 'c');
  });

  test('tolerant of drive-letter case and slashes', () => {
    const upper = [{ id: 'x', file: 'C:\\ws\\src\\Tests.al', line: 1 }];
    assert.strictEqual(testAtCursor(upper, 'c:/ws/src/Tests.al', 5)?.id, 'x');
  });
});

suite('focus: pickFocusedTest', () => {
  const cap = (sourceFile: string) => ({ sourceFile });
  const bucket = (id: string, failed: boolean, files: string[]) => ({ id, failed, captures: files.map(cap) });

  test('the cursor test wins, even with no bucket at all', () => {
    const buckets = [bucket('cur', false, [FILE]), bucket('fail', true, [FILE])];
    assert.strictEqual(pickFocusedTest({ cursorTestId: 'new', currentId: 'cur', buckets, activeFile: FILE }), 'new');
    assert.strictEqual(pickFocusedTest({ cursorTestId: 'new', currentId: undefined, buckets: [], activeFile: FILE }), 'new');
  });

  test('the current focus is kept when it has a bucket, whatever file it reached', () => {
    const buckets = [bucket('fail', true, [FILE]), bucket('cur', false, [OTHER])];
    assert.strictEqual(pickFocusedTest({ cursorTestId: undefined, currentId: 'cur', buckets, activeFile: FILE }), 'cur');
  });

  test('a current focus with no bucket falls through', () => {
    const buckets = [bucket('p', false, [FILE])];
    assert.strictEqual(pickFocusedTest({ cursorTestId: undefined, currentId: 'gone', buckets, activeFile: FILE }), 'p');
  });

  test('the first failing test that reached the file beats an earlier passing one', () => {
    const buckets = [bucket('p', false, [FILE]), bucket('f1', true, [FILE]), bucket('f2', true, [FILE])];
    assert.strictEqual(pickFocusedTest({ cursorTestId: undefined, currentId: undefined, buckets, activeFile: FILE }), 'f1');
  });

  test('a failing test that did not reach the file does not count', () => {
    const buckets = [bucket('p', false, [FILE]), bucket('f', true, [OTHER])];
    assert.strictEqual(pickFocusedTest({ cursorTestId: undefined, currentId: undefined, buckets, activeFile: FILE }), 'p');
  });

  test('otherwise the first test that reached the file', () => {
    const buckets = [bucket('o', false, [OTHER]), bucket('p1', false, [OTHER, FILE]), bucket('p2', false, [FILE])];
    assert.strictEqual(pickFocusedTest({ cursorTestId: undefined, currentId: undefined, buckets, activeFile: FILE }), 'p1');
  });

  test('reaching a file is tolerant of drive-letter case and slashes', () => {
    const buckets = [bucket('p', false, ['C:\\ws\\src\\Tests.al'])];
    assert.strictEqual(pickFocusedTest({ cursorTestId: undefined, currentId: undefined, buckets, activeFile: 'c:/ws/src/Tests.al' }), 'p');
  });

  test('undefined when nothing reached the file', () => {
    const buckets = [bucket('o', true, [OTHER]), bucket('none', false, [])];
    assert.strictEqual(pickFocusedTest({ cursorTestId: undefined, currentId: undefined, buckets, activeFile: FILE }), undefined);
  });

  test('undefined with no active file and no current focus', () => {
    const buckets = [bucket('p', false, [FILE])];
    assert.strictEqual(pickFocusedTest({ cursorTestId: undefined, currentId: undefined, buckets, activeFile: undefined }), undefined);
  });
});

suite('focus: focusChoices', () => {
  const bucket = (id: string, failed: boolean, files: string[]) => ({ id, failed, captures: files.map(sourceFile => ({ sourceFile })) });
  const ids = (buckets: ReturnType<typeof bucket>[], file: string | undefined) => focusChoices(buckets, file).map(b => b.id);

  test('only the buckets that reached the file', () => {
    const buckets = [bucket('o', false, [OTHER]), bucket('p', false, [OTHER, FILE]), bucket('none', false, [])];
    assert.deepStrictEqual(ids(buckets, FILE), ['p']);
  });

  test('failing first, each group in bucket order', () => {
    const buckets = [bucket('p1', false, [FILE]), bucket('f1', true, [FILE]), bucket('p2', false, [FILE]), bucket('f2', true, [FILE])];
    assert.deepStrictEqual(ids(buckets, FILE), ['f1', 'f2', 'p1', 'p2']);
  });

  test('a failing test that did not reach the file is left out', () => {
    assert.deepStrictEqual(ids([bucket('f', true, [OTHER]), bucket('p', false, [FILE])], FILE), ['p']);
  });

  test('empty for a file nothing reached, and with no file', () => {
    const buckets = [bucket('o', true, [OTHER])];
    assert.deepStrictEqual(ids(buckets, FILE), []);
    assert.deepStrictEqual(ids(buckets, undefined), []);
    assert.deepStrictEqual(ids([], FILE), []);
  });

  test('tolerant of drive-letter case and slashes', () => {
    assert.deepStrictEqual(ids([bucket('p', false, ['C:\\ws\\src\\Tests.al'])], 'c:/ws/src/Tests.al'), ['p']);
  });

  test('returns the buckets themselves', () => {
    const b = { ...bucket('p', false, [FILE]), label: 'P' };
    assert.strictEqual(focusChoices([b], FILE)[0].label, 'P');
  });
});
