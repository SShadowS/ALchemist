import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { recordSteps, recordStateAt, RecordState, RecordStep } from '../../src/records/recordReplay';
import { CapturedValue, RecordEvent, RecordLoad, RecordTransactionEnd, RecordWrite } from '../../src/execution/protocolV2Types';

// Cut from an alpha.18 run of Probe.al next to it: one test per line, events and captures as the runner sent them.
const FIXTURE = path.resolve(__dirname, '../../../test/fixtures/record-events/probe-alpha18.ndjson');
const TESTS: Array<{ name: string; recordEvents: RecordEvent[]; capturedValues: CapturedValue[] }> =
  fs.readFileSync(FIXTURE, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const probe = (method: string) => TESTS.find(t => t.name.endsWith(`.${method}`))!;

/** The state right after the step with this `seq`. */
function after(steps: RecordStep[], seq: number): RecordState {
  const n = steps.findIndex(s => s.seq === seq);
  assert.ok(n >= 0, `no step with seq ${seq}`);
  return recordStateAt(steps, n);
}
const end = (steps: RecordStep[]) => recordStateAt(steps, steps.length - 1);
const variable = (s: RecordState, id: string) => s.variables.find(v => v.id === id)!;
const row = (s: RecordState, ...key: unknown[]) => s.tables[0].rows.find(r => r.id === JSON.stringify(key))!;
const kindOf = (s: RecordStep) => 'assign' in s ? 'assign' : s.event.kind === 'write' ? s.event.operation : s.event.kind;

// Hand-made events on one table with key "No." (1) and the fields Amount (3) and Category (4).
const TABLE = { id: 50100, name: 'Item' };
const key = (no: number) => [{ id: 1, name: 'No.', value: no }];
const amount = (before: unknown, after: unknown) => ({ id: 3, name: 'Amount', before, after });
function write(seq: number, operation: RecordWrite['operation'], no: number | undefined, more: Partial<RecordWrite> = {}): { seq: number; event: RecordWrite } {
  return { seq, event: { seq, kind: 'write', operation, ok: true, runTrigger: false, table: TABLE, temporary: false,
    ...(no === undefined ? {} : { key: key(no) }), fields: [], scopeName: 'Run', variableName: 'A', file: 'C:/ws/X.al', line: seq, ...more } };
}
function load(seq: number, no: number | undefined, more: Partial<RecordLoad> = {}): { seq: number; event: RecordLoad } {
  return { seq, event: { seq, kind: 'load', operation: 'load', found: true, table: TABLE, temporary: false,
    ...(no === undefined ? {} : { key: key(no) }), scopeName: 'Run', variableName: 'A', file: 'C:/ws/X.al', line: seq, ...more } };
}
function rollback(seq: number, undone: number[]): { seq: number; event: RecordTransactionEnd } {
  return { seq, event: { seq, kind: 'transactionEnd', operation: 'rollback', by: 'assertError', undone, file: 'C:/ws/X.al', line: seq } };
}
function assign(seq: number, fieldValue: unknown, more: Partial<CapturedValue> = {}): { seq: number; assign: CapturedValue } {
  return { seq, assign: { seq, scopeName: 'Run', variableName: 'A', value: '1', statementId: seq, field: { id: 3, name: 'Amount' }, fieldValue, ...more } };
}

suite('recordSteps', () => {
  test('puts the events and the field assignments of a test in one seq order', () => {
    const steps = recordSteps(probe('ModifyInLoop'));
    assert.deepStrictEqual(steps.map(s => s.seq), [4, 5, 6, 9, 13, 14, 15, 16, 20, 21, 22, 23, 26, 27, 28, 30, 31, 32, 34, 35, 36, 38, 39]);
    assert.deepStrictEqual(steps.slice(0, 4).map(kindOf), ['assign', 'assign', 'assign', 'insert']);
    assert.deepStrictEqual(steps.slice(12).map(kindOf), ['load', 'assign', 'modify', 'load', 'assign', 'modify', 'load', 'assign', 'modify', 'load', 'load']);
  });

  test('drops the events of a dependency and a transaction end with no file', () => {
    const events = recordSteps(probe('ModifyInLoop')).flatMap(s => 'event' in s ? [s.event] : []);
    assert.ok(events.every(e => !e.inDependency));
    assert.ok(events.every(e => e.kind === 'transactionEnd' || e.table.name === 'Chk Line'));
    assert.ok(events.every(e => e.kind !== 'transactionEnd'));
  });

  test('keeps a transaction end that has a file', () => {
    const ends = recordSteps(probe('TwoCopiesRollback')).filter(s => 'event' in s && s.event.kind === 'transactionEnd');
    assert.deepStrictEqual(ends.map(s => s.seq), [9]);
  });

  test('keeps everything when asked', () => {
    const t = probe('ModifyInLoop');
    const steps = recordSteps(t, true);
    assert.strictEqual(steps.length, t.recordEvents.length + 12);
    assert.strictEqual(steps[0].seq, 0);
    assert.strictEqual(steps[steps.length - 1].seq, 45);
  });

  test('a capture is a step only when it assigns a field and has a seq', () => {
    const noField: CapturedValue = { seq: 1, scopeName: 'Run', variableName: 'A', value: '1', statementId: 1 };
    const noSeq: CapturedValue = { scopeName: 'Run', variableName: 'A', value: '1', statementId: 2, field: { id: 3, name: 'Amount' }, fieldValue: 5 };
    const steps = recordSteps({ recordEvents: [load(3, 1).event], capturedValues: [noField, noSeq, assign(2, 7).assign] });
    assert.deepStrictEqual(steps.map(kindOf), ['assign', 'load']);
  });

  test('a test with no events and no captures has no steps', () => {
    assert.deepStrictEqual(recordSteps({}), []);
  });

  test('does not change the arrays it was given', () => {
    const t = probe('OppositeOrder');
    const before = JSON.stringify(t);
    end(recordSteps(t));
    assert.strictEqual(JSON.stringify(t), before);
  });
});

suite('recordStateAt on the probe run', () => {
  test('before the first step there is nothing', () => {
    assert.deepStrictEqual(recordStateAt(recordSteps(probe('ModifyInLoop')), -1), { tables: [], variables: [] });
  });

  test('a step past the end gives the end state', () => {
    const steps = recordSteps(probe('ModifyInLoop'));
    assert.deepStrictEqual(recordStateAt(steps, 999), end(steps));
  });

  test('assignments before the first write sit in the variable, and no table is known yet', () => {
    const s = after(recordSteps(probe('ModifyInLoop')), 6);
    assert.deepStrictEqual(s.tables, []);
    assert.deepStrictEqual(s.variables, [{
      id: 'Make·L', scopeName: 'Make', variableName: 'L', loads: 0, loaded: {}, stale: false,
      pending: { 1: { id: 1, name: 'Header No.', value: 'H1' }, 2: { id: 2, name: 'Line No.', value: 1 }, 3: { id: 3, name: 'Amount', value: 100 } },
    }]);
  });

  test('an insert makes a new row and empties the pending fields of its variable', () => {
    const s = after(recordSteps(probe('ModifyInLoop')), 9);
    const t = s.tables[0];
    assert.deepStrictEqual({ id: t.id, table: t.table, temporary: t.temporary }, { id: '71001', table: { id: 71001, name: 'Chk Line' }, temporary: false });
    assert.deepStrictEqual(t.keyFields, [{ id: 1, name: 'Header No.' }, { id: 2, name: 'Line No.' }]);
    assert.deepStrictEqual(t.fields, [{ id: 3, name: 'Amount' }]);
    assert.deepStrictEqual(t.rows, [{
      id: '["H1",1]', key: [{ id: 1, name: 'Header No.', value: 'H1' }, { id: 2, name: 'Line No.', value: 1 }],
      status: 'live', isNew: true, cells: { 3: { id: 3, name: 'Amount', value: 100, first: 100, changed: false } }, loadedBy: {}, unnamedLoads: 0,
    }]);
    const v = variable(s, 'Make·L');
    assert.deepStrictEqual(v.pending, {});
    assert.deepStrictEqual(v.loaded, { 3: 100 });
    assert.strictEqual(v.tableId, '71001');
    assert.strictEqual(v.rowId, '["H1",1]');
    assert.strictEqual(v.stale, false);
  });

  test('an assignment to a variable that holds a row carries the old value, key fields too', () => {
    const s = after(recordSteps(probe('ModifyInLoop')), 15);
    assert.deepStrictEqual(variable(s, 'Make·L').pending, {
      1: { id: 1, name: 'Header No.', value: 'H1', old: 'H1' }, 2: { id: 2, name: 'Line No.', value: 2, old: 1 }, 3: { id: 3, name: 'Amount', value: 200, old: 100 },
    });
  });

  test('an assignment does not touch the table', () => {
    const s = after(recordSteps(probe('ModifyInLoop')), 27);
    assert.deepStrictEqual(row(s, 'H1', 1).cells[3], { id: 3, name: 'Amount', value: 100, first: 100, changed: false });
    assert.deepStrictEqual(variable(s, 'ApplyDiscount·L').pending, { 3: { id: 3, name: 'Amount', value: 90, old: 100 } });
  });

  test('a modify changes the cell and keeps its first value', () => {
    const steps = recordSteps(probe('ModifyInLoop'));
    const s = after(steps, 28);
    assert.deepStrictEqual(row(s, 'H1', 1).cells[3], { id: 3, name: 'Amount', value: 90, first: 100, changed: true });
    assert.deepStrictEqual(variable(s, 'ApplyDiscount·L').pending, {});
    assert.deepStrictEqual(variable(s, 'ApplyDiscount·L').loaded, { 3: 90 });
    assert.deepStrictEqual(end(steps).tables[0].rows.map(r => [r.status, r.isNew, r.cells[3].value, r.cells[3].first]),
      [['live', true, 90, 100], ['live', true, 180, 200], ['live', true, 270, 300]]);
  });

  test('a row knows which variable loaded it, and as its nth load', () => {
    const s = end(recordSteps(probe('ModifyInLoop')));
    assert.deepStrictEqual(row(s, 'H1', 1).loadedBy, { 'ApplyDiscount·L': [1] });
    assert.deepStrictEqual(row(s, 'H1', 2).loadedBy, { 'ApplyDiscount·L': [2], 'ModifyInLoop·L': [1] });
    assert.deepStrictEqual(row(s, 'H1', 3).loadedBy, { 'ApplyDiscount·L': [3] });
    assert.strictEqual(variable(s, 'ApplyDiscount·L').loads, 3);
  });

  test('a load puts the key and the known values of the row in the variable', () => {
    const s = after(recordSteps(probe('ModifyInLoop')), 39);
    const v = variable(s, 'ModifyInLoop·L');
    assert.deepStrictEqual(v.key?.map(k => k.value), ['H1', 2]);
    assert.deepStrictEqual(v.loaded, { 3: 180 });
    assert.strictEqual(v.stale, false);
  });

  test('a Next that finds nothing leaves the variable on its row, with a note and no key', () => {
    const steps = recordSteps(probe('ModifyInLoop'));
    const v = variable(after(steps, 38), 'ApplyDiscount·L');
    assert.deepStrictEqual(v.notFound, {});
    assert.strictEqual(v.rowId, '["H1",3]');
    assert.strictEqual(variable(after(steps, 36), 'ApplyDiscount·L').notFound, undefined);
  });

  test('a delete keeps the row, marked deleted, with its values', () => {
    const steps = recordSteps(probe('LoadsAndDeletes'));
    assert.strictEqual(row(after(steps, 24), 'H2', 1).status, 'live');
    const s = end(steps);
    assert.deepStrictEqual(s.tables[0].rows.map(r => [r.id, r.status, r.cells[3].value]),
      [['["H2",1]', 'deleted', 100], ['["H2",2]', 'deleted', 200], ['["H2",3]', 'live', 300]]);
    assert.strictEqual(row(s, 'H2', 1).cells[3].changed, false);
  });

  test('a Get that finds nothing notes the key asked for and makes no row', () => {
    const s = end(recordSteps(probe('LoadsAndDeletes')));
    const v = variable(s, 'LoadsAndDeletes·L');
    assert.deepStrictEqual(v.notFound?.key?.map(k => k.value), ['H2', 2]);
    assert.strictEqual(v.rowId, undefined);
    assert.strictEqual(v.tableId, '71001');
    assert.strictEqual(s.tables[0].rows.length, 3);
  });

  test('a variable is stale once another variable wrote its row', () => {
    const steps = recordSteps(probe('TwoCopiesRollback'));
    const loaded = after(steps, 12);
    assert.deepStrictEqual([variable(loaded, 'TwoCopiesRollback·A').stale, variable(loaded, 'TwoCopiesRollback·B').stale], [false, false]);
    const written = after(steps, 15);
    assert.deepStrictEqual([variable(written, 'TwoCopiesRollback·A').stale, variable(written, 'TwoCopiesRollback·B').stale], [true, false]);
    assert.deepStrictEqual(variable(written, 'TwoCopiesRollback·A').loaded, { 3: 100 });
    assert.deepStrictEqual(variable(written, 'TwoCopiesRollback·B').loaded, { 3: 500 });
  });

  test('a field the variable never saw a value of has no old value', () => {
    const s = after(recordSteps(probe('TwoCopiesRollback')), 17);
    assert.deepStrictEqual(variable(s, 'TwoCopiesRollback·A').pending, { 4: { id: 4, name: 'Category', value: 'VIP' } });
    assert.strictEqual(variable(s, 'TwoCopiesRollback·A').stale, true);
  });

  test('the write of the stale variable turns the staleness around', () => {
    const s = after(recordSteps(probe('TwoCopiesRollback')), 18);
    assert.deepStrictEqual([variable(s, 'TwoCopiesRollback·A').stale, variable(s, 'TwoCopiesRollback·B').stale], [false, true]);
    assert.deepStrictEqual(row(s, 'H3', 1).cells, {
      3: { id: 3, name: 'Amount', value: 100, first: 100, changed: false },
      4: { id: 4, name: 'Category', value: 'VIP', first: '', changed: true },
    });
    assert.deepStrictEqual(s.tables[0].fields, [{ id: 3, name: 'Amount' }, { id: 4, name: 'Category' }]);
    assert.deepStrictEqual(variable(s, 'TwoCopiesRollback·A').loaded, { 3: 100, 4: 'VIP' });
  });

  test('a commit changes nothing', () => {
    const steps = recordSteps(probe('TwoCopiesRollback'));
    assert.deepStrictEqual(after(steps, 9), after(steps, 7));
  });

  test('a rollback marks the insert it names as rolled back', () => {
    const steps = recordSteps(probe('RollbackUndoesInsert'));
    assert.strictEqual(row(after(steps, 7), 'H4', 1).status, 'live');
    const s = after(steps, 9);
    assert.strictEqual(row(s, 'H4', 1).status, 'rolledBack');
    assert.strictEqual(row(s, 'H4', 1).isNew, true);
    assert.strictEqual(variable(s, 'Make·L').stale, false);
    assert.deepStrictEqual(variable(end(steps), 'RollbackUndoesInsert·A').notFound?.key?.map(k => k.value), ['H4', 1]);
  });

  test('a load with no variable name counts on the row and moves no variable', () => {
    const steps = recordSteps(probe('OppositeOrder'));
    const s = after(steps, 33);
    assert.strictEqual(row(s, 'H5', 2).unnamedLoads, 2);
    assert.deepStrictEqual(row(s, 'H5', 2).loadedBy, {});
    assert.strictEqual(variable(s, 'OppositeOrder·Src').rowId, '["H5",1]');
    assert.strictEqual(variable(s, 'OppositeOrder·Dst').rowId, '["H5",3]');
  });

  test('a write names the row its variable holds, also when no load named the variable', () => {
    const steps = recordSteps(probe('OppositeOrder'));
    const v = variable(after(steps, 36), 'OppositeOrder·Dst');
    assert.strictEqual(v.rowId, '["H5",2]');
    assert.deepStrictEqual(v.pending, {});
    assert.strictEqual(v.stale, false);
  });

  test('a modify with no changed field leaves the cells alone', () => {
    const s = end(recordSteps(probe('OppositeOrder')));
    assert.deepStrictEqual(s.tables[0].rows.map(r => [r.cells[3].value, r.cells[3].changed]), [[100, false], [200, false], [100, true]]);
  });

  test('with the dependency events the test runner table shows up too', () => {
    const s = end(recordSteps(probe('ModifyInLoop'), true));
    assert.deepStrictEqual(s.tables.map(t => t.table.name), ['Test Method Line', 'CDS Connection Setup', 'CRM Connection Setup', 'Chk Line']);
    assert.strictEqual(s.tables[0].rows[0].unnamedLoads, 2);
    assert.strictEqual(s.tables[0].rows[0].isNew, false);
    assert.deepStrictEqual(s.tables[1].rows, []);
  });
});

suite('recordStateAt on hand-made events', () => {
  test('a found load of a row nothing wrote gives a row with no values', () => {
    const s = end([load(1, 7)]);
    assert.deepStrictEqual(s.tables[0].rows, [{ id: '[7]', key: key(7), status: 'live', isNew: false, cells: {}, loadedBy: { 'Run·A': [1] }, unnamedLoads: 0 }]);
    assert.deepStrictEqual(s.tables[0].fields, []);
  });

  test('a modify of a row nothing inserted takes its first value from before', () => {
    const s = end([write(1, 'modify', 7, { fields: [amount(10, 20)] })]);
    assert.deepStrictEqual(s.tables[0].rows[0].cells[3], { id: 3, name: 'Amount', value: 20, first: 10, changed: true });
    assert.strictEqual(s.tables[0].rows[0].isNew, false);
  });

  test('a delete of a row nothing inserted takes its values from before', () => {
    const s = end([write(1, 'delete', 7, { fields: [amount(10, undefined)] })]);
    assert.deepStrictEqual(s.tables[0].rows[0].cells[3], { id: 3, name: 'Amount', value: 10, first: 10, changed: false });
    assert.strictEqual(s.tables[0].rows[0].status, 'deleted');
  });

  test('a rollback takes a modify back to its before value and marks the cell', () => {
    const steps = [write(1, 'insert', 7, { fields: [amount(undefined, 10)] }), write(2, 'modify', 7, { fields: [amount(10, 20)] }), rollback(3, [2])];
    const s = end(steps);
    assert.deepStrictEqual(s.tables[0].rows[0].cells[3], { id: 3, name: 'Amount', value: 10, first: 10, changed: false, rolledBack: true });
    assert.strictEqual(s.tables[0].rows[0].status, 'live');
  });

  test('a rollback undoes only the writes it names', () => {
    const steps = [write(1, 'insert', 7, { fields: [amount(undefined, 10)] }), write(2, 'insert', 8, { fields: [amount(undefined, 11)] }),
      write(3, 'modify', 7, { fields: [amount(10, 20)] }), rollback(4, [2])];
    const s = end(steps);
    assert.deepStrictEqual(s.tables[0].rows.map(r => [r.id, r.status, r.cells[3].value]), [['[7]', 'live', 20], ['[8]', 'rolledBack', 11]]);
  });

  test('a rollback takes several writes of one row back, newest first', () => {
    const steps = [write(1, 'modify', 7, { fields: [amount(10, 20)] }), write(2, 'modify', 7, { fields: [amount(20, 30)] }), rollback(3, [1, 2])];
    assert.strictEqual(end(steps).tables[0].rows[0].cells[3].value, 10);
  });

  test('a rollback brings a deleted row back', () => {
    const steps = [write(1, 'insert', 7, { fields: [amount(undefined, 10)] }), write(2, 'delete', 7, { fields: [amount(10, undefined)] }), rollback(3, [2])];
    const r = end(steps).tables[0].rows[0];
    assert.deepStrictEqual([r.status, r.isNew, r.cells[3].value], ['live', true, 10]);
  });

  test('a rollback of a delete and a new insert of the same key gives the first row back', () => {
    const steps = [write(1, 'insert', 7, { fields: [amount(undefined, 10)] }), write(2, 'delete', 7, { fields: [amount(10, undefined)] }),
      write(3, 'insert', 7, { fields: [amount(undefined, 99)] }), rollback(4, [2, 3])];
    assert.deepStrictEqual(after(steps, 3).tables[0].rows.map(r => [r.status, r.cells[3].value]), [['live', 99]]);
    assert.deepStrictEqual(end(steps).tables[0].rows.map(r => [r.status, r.cells[3].value]), [['live', 10]]);
  });

  test('a rollback that names a write that is not in the steps does nothing', () => {
    const steps = [write(1, 'insert', 7, { fields: [amount(undefined, 10)] }), rollback(2, [0, 5])];
    assert.strictEqual(end(steps).tables[0].rows[0].status, 'live');
  });

  test('a rollback with no undone list does nothing', () => {
    const end2 = rollback(2, []);
    delete end2.event.undone;
    assert.strictEqual(end([write(1, 'insert', 7, { fields: [] }), end2]).tables[0].rows[0].status, 'live');
  });

  test('after a rollback the variable that wrote is stale: it still holds what was taken back', () => {
    const steps = [load(1, 7), assign(2, 20), write(3, 'modify', 7, { fields: [amount(10, 20)] }), rollback(4, [3])];
    assert.strictEqual(after(steps, 3).variables[0].stale, false);
    assert.strictEqual(end(steps).variables[0].stale, true);
  });

  test('a variable that loaded before a write that was rolled back is not stale any more', () => {
    const steps = [load(1, 7), write(2, 'modify', 7, { fields: [amount(10, 20)], variableName: 'B' }), rollback(3, [2])];
    assert.strictEqual(after(steps, 2).variables[0].stale, true);
    assert.strictEqual(end(steps).variables[0].stale, false);
  });

  test('a variable is not stale against a deleted row', () => {
    const steps = [load(1, 7), write(2, 'modify', 7, { fields: [amount(10, 20)], variableName: 'B' }), write(3, 'delete', 7, { fields: [], variableName: 'B' })];
    assert.strictEqual(end(steps).variables[0].stale, false);
  });

  test('a write with no variable name makes the holder of the row stale', () => {
    const noName = write(2, 'modify', 7, { fields: [amount(10, 20)] });
    delete noName.event.variableName;
    const s = end([load(1, 7), noName]);
    assert.strictEqual(s.variables.length, 1);
    assert.strictEqual(s.variables[0].stale, true);
  });

  test('a failed write that never reached the store changes no row and keeps the pending fields', () => {
    const failed = write(3, 'modify', 7, { ok: false });
    delete failed.event.fields;
    const s = end([load(1, 7), assign(2, 20), failed]);
    assert.deepStrictEqual(s.tables[0].rows[0].cells, {});
    assert.deepStrictEqual(s.variables[0].pending, { 3: { id: 3, name: 'Amount', value: 20 } });
  });

  test('a failed insert makes no row', () => {
    const failed = write(1, 'insert', 7, { ok: false, errorDeferred: true });
    delete failed.event.fields;
    assert.deepStrictEqual(end([failed]).tables[0].rows, []);
  });

  test('a failed write that reached the store changes the row and keeps the pending fields', () => {
    const s = end([load(1, 7), assign(2, 20), write(3, 'modify', 7, { ok: false, fields: [amount(10, 20)] })]);
    assert.strictEqual(s.tables[0].rows[0].cells[3].value, 20);
    assert.deepStrictEqual(Object.keys(s.variables[0].pending), ['3']);
  });

  test('a write the recorder saw no row of syncs the variable and changes no row', () => {
    const incomplete = write(3, 'modify', 7, { incomplete: true });
    delete incomplete.event.fields;
    const s = end([load(1, 7), assign(2, 20), incomplete]);
    assert.deepStrictEqual(s.tables[0].rows[0].cells, {});
    assert.deepStrictEqual(s.variables[0].pending, {});
  });

  test('a later assignment to the same field replaces the pending value and keeps the old one', () => {
    const steps = [write(1, 'insert', 7, { fields: [amount(undefined, 10)] }), assign(2, 20), assign(3, 30)];
    assert.deepStrictEqual(end(steps).variables[0].pending, { 3: { id: 3, name: 'Amount', value: 30, old: 10 } });
  });

  test('an assigned value that could not be read carries the reason', () => {
    const s = end([assign(1, null, { fieldCaptureError: 'Blob' })]);
    assert.deepStrictEqual(s.variables[0].pending, { 3: { id: 3, name: 'Amount', value: null, error: 'Blob' } });
  });

  test('a load drops the pending fields', () => {
    assert.deepStrictEqual(end([assign(1, 20), load(2, 7)]).variables[0].pending, {});
  });

  test('a load that finds nothing keeps the pending fields, and the next step of the variable drops the note', () => {
    const steps = [assign(1, 20), load(2, 7, { found: false }), assign(3, 30)];
    assert.deepStrictEqual(after(steps, 2).variables[0].notFound, { key: key(7) });
    assert.deepStrictEqual(Object.keys(after(steps, 2).variables[0].pending), ['3']);
    assert.strictEqual(end(steps).variables[0].notFound, undefined);
  });

  test('a found load of a row seen deleted makes it live again', () => {
    const steps = [write(1, 'delete', 7, { fields: [] }), load(2, 7)];
    assert.strictEqual(end(steps).tables[0].rows[0].status, 'live');
  });

  test('a second load of the same row by the same variable is listed with both numbers', () => {
    const s = end([load(1, 7), load(2, 8), load(3, 7)]);
    assert.deepStrictEqual(s.tables[0].rows[0].loadedBy, { 'Run·A': [1, 3] });
    assert.strictEqual(s.variables[0].rowId, '[7]');
  });

  test('variables of the same name in two routines are two variables', () => {
    const s = end([load(1, 7), load(2, 7, { scopeName: 'Other' })]);
    assert.deepStrictEqual(s.variables.map(v => v.id), ['Run·A', 'Other·A']);
    assert.deepStrictEqual(s.tables[0].rows[0].loadedBy, { 'Run·A': [1], 'Other·A': [1] });
  });

  test('a rename moves the row to its new key, and the rollback moves it back', () => {
    const steps = [write(1, 'insert', 7, { fields: [amount(undefined, 10)] }),
      write(2, 'rename', 7, { fields: [{ id: 1, name: 'No.', before: 7, after: 9 }] }), rollback(3, [2])];
    const s = after(steps, 2);
    assert.deepStrictEqual(s.tables[0].rows.map(r => [r.id, r.key[0].value, r.cells[3].value]), [['[9]', 9, 10]]);
    assert.deepStrictEqual(s.tables[0].fields, [{ id: 3, name: 'Amount' }]);
    assert.strictEqual(s.variables[0].rowId, '[9]');
    assert.deepStrictEqual(end(steps).tables[0].rows.map(r => [r.id, r.key[0].value]), [['[7]', 7]]);
  });

  test('a write of many rows changes no row and marks the rows of the table as not certain', () => {
    const steps = [write(1, 'insert', 7, { fields: [amount(undefined, 10)] }), write(2, 'deleteAll', undefined, { fields: undefined })];
    assert.strictEqual(after(steps, 1).tables[0].rowsUnknown, undefined);
    const t = end(steps).tables[0];
    assert.strictEqual(t.rowsUnknown, true);
    assert.strictEqual(t.rows[0].status, 'live');
  });

  test('a write of many rows that wrote no row leaves the table certain', () => {
    const steps = [write(1, 'modifyAll', undefined, { rows: 0, fields: [amount(undefined, 5)] })];
    assert.strictEqual(end(steps).tables[0].rowsUnknown, undefined);
  });

  test('a temporary table is a table of its own', () => {
    const s = end([write(1, 'insert', 7, { fields: [] }), write(2, 'insert', 7, { fields: [], temporary: true })]);
    assert.deepStrictEqual(s.tables.map(t => [t.id, t.temporary, t.rows.length]), [['50100', false, 1], ['50100:temp', true, 1]]);
  });

  test('the state is plain data', () => {
    const steps = recordSteps(probe('TwoCopiesRollback'));
    const s = end(steps);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s)), s);
  });
});
