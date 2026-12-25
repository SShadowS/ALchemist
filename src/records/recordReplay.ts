// The state model of the record view: the steps of one test, and the tables and record variables after each step.
// Built only from what the events say; an assignment never stands in for an operation.
import { CapturedValue, RecordEvent, RecordLoad, RecordNamed, RecordWrite, TestRecordEvents } from '../execution/protocolV2Types';

export type RecordKey = NonNullable<RecordWrite['key']>;

/** One tick of the scrubber: a field assignment in memory, or a record event. */
export type RecordStep = { seq: number } & ({ assign: CapturedValue } | { event: RecordEvent });

export interface RecordCell extends RecordNamed {
  value: unknown;
  /** The first value seen for the cell. */
  first: unknown;
  changed: boolean;
  /** A rollback took a write of this cell back. */
  rolledBack?: true;
}

export interface RecordRowState {
  /** The key values as JSON; unique in its table. */
  id: string;
  key: RecordKey;
  status: 'live' | 'deleted' | 'rolledBack';
  /** Inserted in this test. */
  isNew: boolean;
  /** By field id. Only the fields an event named. */
  cells: Record<number, RecordCell>;
  /** By variable id: which of its loads read this row (1 = its first). */
  loadedBy: Record<string, number[]>;
  /** Loads the runner named no variable for. */
  unnamedLoads: number;
}

export interface RecordTableState {
  id: string;
  table: RecordNamed;
  temporary: boolean;
  keyFields: RecordNamed[];
  /** The other columns, in the order the events named them. */
  fields: RecordNamed[];
  rows: RecordRowState[];
  /** A write of many rows ran (modifyAll, deleteAll, truncate): the events do not say which rows. */
  rowsUnknown?: true;
}

export interface RecordPendingField extends RecordNamed {
  value: unknown;
  /** What the row had in the field when the variable loaded or wrote it; absent when no event told. */
  old?: unknown;
  /** Why the value could not be read. */
  error?: string;
}

export interface RecordVariableState {
  /** scopeName·variableName */
  id: string;
  scopeName: string;
  variableName: string;
  tableId?: string;
  /** The row it last loaded or wrote. */
  rowId?: string;
  key?: RecordKey;
  /** How many rows it has loaded. */
  loads: number;
  /** By field id: the known values of its row at its last load or write. */
  loaded: Record<number, unknown>;
  /** By field id: assigned and not written. */
  pending: Record<number, RecordPendingField>;
  /** Its row is live and was written or rolled back since the variable loaded or wrote it. */
  stale: boolean;
  /** Its last load found nothing; `key` is the key a Get asked for. */
  notFound?: { key?: RecordKey };
}

export interface RecordState {
  tables: RecordTableState[];
  variables: RecordVariableState[];
}

/** The steps of one test in `seq` order. Events of a dependency and a transaction end with no file are left out unless `all`. */
export function recordSteps(test: TestRecordEvents & { capturedValues?: CapturedValue[] }, all = false): RecordStep[] {
  const events = (test.recordEvents ?? []).filter(e => all || !(e.inDependency || (e.kind === 'transactionEnd' && !e.file)));
  const assigns = (test.capturedValues ?? []).flatMap(c => c.field && c.seq !== undefined ? [{ seq: c.seq, assign: c }] : []);
  return [...events.map(event => ({ seq: event.seq, event })), ...assigns].sort((a, b) => a.seq - b.seq);
}

interface Row extends RecordRowState { ver: number }
interface Table extends Omit<RecordTableState, 'rows'> { rows: Map<string, Row> }
interface Variable extends RecordVariableState { ver: number }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const rowIdOf = (key: RecordKey) => JSON.stringify(key.map(k => k.value));
// ponytail: every temporary variable of a table shares one box; the events carry no id of the temporary table.
export const tableIdOf = (e: RecordWrite | RecordLoad) => `${e.table.id}${e.temporary ? ':temp' : ''}`;

/** The tables and record variables after step `n` (0-based; -1 is before the first). */
// ponytail: replays from the first step on every call; keep snapshots if a test with thousands of steps scrubs slowly.
export function recordStateAt(steps: RecordStep[], n: number): RecordState {
  const tables = new Map<string, Table>(), variables = new Map<string, Variable>(), undo = new Map<number, () => void>();
  let version = 0;

  // ponytail: a variable is its routine name and its own name, so two routines of one name in two objects share one.
  const variableOf = (at: { scopeName?: string; variableName?: string }): Variable | undefined => {
    if (!at.variableName) { return undefined; }
    const scopeName = at.scopeName ?? '', id = `${scopeName}·${at.variableName}`;
    let v = variables.get(id);
    if (!v) { variables.set(id, v = { id, scopeName, variableName: at.variableName, loads: 0, loaded: {}, pending: {}, stale: false, ver: 0 }); }
    delete v.notFound;
    return v;
  };
  const tableOf = (e: RecordWrite | RecordLoad): Table => {
    const id = tableIdOf(e);
    let t = tables.get(id);
    if (!t) { tables.set(id, t = { id, table: e.table, temporary: e.temporary, keyFields: [], fields: [], rows: new Map() }); }
    return t;
  };
  const rowOf = (t: Table, key: RecordKey): Row => {
    if (!t.keyFields.length) { t.keyFields = key.map(({ id, name }) => ({ id, name })); }
    const id = rowIdOf(key);
    let r = t.rows.get(id);
    if (!r) { t.rows.set(id, r = { id, key, status: 'live', isNew: false, cells: {}, loadedBy: {}, unnamedLoads: 0, ver: ++version }); }
    return r;
  };
  const setCell = (t: Table, r: Row, f: RecordNamed, value: unknown, first = value): RecordCell => {
    if (!t.fields.some(x => x.id === f.id)) { t.fields.push({ id: f.id, name: f.name }); }
    const c = r.cells[f.id] ??= { id: f.id, name: f.name, value: first, first, changed: false };
    c.value = value;
    c.changed = !same(value, c.first);
    return c;
  };
  const valuesOf = (r: Row) => Object.fromEntries(Object.values(r.cells).map(c => [c.id, c.value]));
  /** Points the variable at the row it just loaded or wrote. */
  const hold = (v: Variable, key: RecordKey, r: Row | undefined, keepValues = false) => {
    v.key = key;
    v.rowId = rowIdOf(key);
    v.pending = {};
    v.ver = r?.ver ?? 0;
    if (r && !keepValues) { v.loaded = valuesOf(r); }
  };

  const write = (e: RecordWrite) => {
    const v = variableOf(e), t = tableOf(e), fields = e.fields;
    if (v) { v.tableId = t.id; }
    if (!e.key) {
      if (e.rows !== 0) { t.rowsUnknown = true; }
      return;
    }
    let key = e.key;
    const id = rowIdOf(key);
    // With `fields` the row reached the store, whatever `ok` says.
    if (fields && e.operation === 'insert') {
      const before = t.rows.get(id);
      t.rows.delete(id);
      const r = rowOf(t, key);
      r.isNew = true;
      fields.forEach(f => setCell(t, r, f, f.after));
      undo.set(e.seq, () => { if (before) { t.rows.set(id, before); } else { r.status = 'rolledBack'; } });
    } else if (fields) {
      const r = rowOf(t, key), ver = r.ver;
      if (e.operation === 'delete') {
        fields.filter(f => !(f.id in r.cells)).forEach(f => setCell(t, r, f, f.before));
        r.status = 'deleted';
        undo.set(e.seq, () => { r.status = 'live'; });
      } else if (e.operation === 'rename') {
        const old = key;
        key = old.map(k => { const f = fields.find(x => x.id === k.id); return f ? { ...k, value: f.after } : k; });
        const move = (to: RecordKey, toVer: number) => { t.rows.delete(r.id); r.key = to; r.id = rowIdOf(to); r.ver = toVer; t.rows.set(r.id, r); };
        move(key, ++version);
        undo.set(e.seq, () => move(old, ver));
      } else {
        fields.forEach(f => setCell(t, r, f, f.after, f.before));
        if (fields.length) { r.ver = ++version; }
        undo.set(e.seq, () => { fields.forEach(f => { setCell(t, r, f, f.before).rolledBack = true; }); r.ver = ver; });
      }
    }
    if (v && e.ok) { hold(v, key, t.rows.get(rowIdOf(key)), e.operation === 'delete'); }
  };

  const load = (e: RecordLoad) => {
    const v = variableOf(e), t = tableOf(e);
    if (v) { v.tableId = t.id; }
    if (!e.found) {
      if (v) { v.notFound = e.key ? { key: e.key } : {}; }
      return;
    }
    if (!e.key) { return; }
    const r = rowOf(t, e.key);
    r.status = 'live'; // a load that found it is the newer fact
    if (!v) { r.unnamedLoads++; return; }
    (r.loadedBy[v.id] ??= []).push(++v.loads);
    hold(v, e.key, r);
  };

  const assign = (c: CapturedValue) => {
    const v = variableOf(c), f = c.field;
    if (!v || !f) { return; }
    const held = v.key?.find(k => k.id === f.id);
    v.pending[f.id] = {
      id: f.id, name: f.name, value: c.fieldValue,
      ...(f.id in v.loaded ? { old: v.loaded[f.id] } : held ? { old: held.value } : {}),
      ...(c.fieldCaptureError ? { error: c.fieldCaptureError } : {}),
    };
  };

  for (const step of steps.slice(0, n + 1)) {
    if ('assign' in step) { assign(step.assign); continue; }
    const e = step.event;
    if (e.kind === 'write') { write(e); }
    else if (e.kind === 'load') { load(e); }
    else if (e.operation === 'rollback') { [...(e.undone ?? [])].sort((a, b) => b - a).forEach(seq => undo.get(seq)?.()); }
  }

  return {
    tables: [...tables.values()].map(t => ({ ...t, rows: [...t.rows.values()].map(({ ver: _, ...r }) => r) })),
    variables: [...variables.values()].map(({ ver, ...v }) => {
      const r = v.tableId === undefined || v.rowId === undefined ? undefined : tables.get(v.tableId)?.rows.get(v.rowId);
      return { ...v, stale: r?.status === 'live' && r.ver !== ver };
    }),
  };
}
