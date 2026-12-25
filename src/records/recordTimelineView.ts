// The record view as HTML: the ticks, what a step did, the memory boxes and the table boxes.
// Pure: built from the steps and the state model only.
import { CapturedValue, RecordLoad, RecordTransactionEnd, RecordWrite, TestRecordEvents } from '../execution/protocolV2Types';
import { RecordKey, RecordRowState, RecordState, RecordStep, RecordTableState, RecordVariableState, recordStateAt, rowIdOf, tableIdOf } from './recordReplay';
import { escapeHtml } from '../webviewHtml';

export interface RecordPlace { file: string; line: number }

/** What the page shows for one step. */
export interface RecordView {
  /** The step shown, 0-based, clamped to the steps there are. */
  n: number;
  count: number;
  what: string;
  mem: string;
  tables: string;
}

const text = (v: unknown): string => v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
const esc = (v: unknown) => escapeHtml(text(v));
const bold = (v: unknown) => `<b>${esc(v)}</b>`;
const keyText = (key: RecordKey) => key.map(k => text(k.value)).join(', ');
const fieldName = (name: string) => /^\w+$/.test(name) ? name : `"${name}"`;
const num = (v: unknown) => typeof v === 'number' ? 'num' : '';
const was = (v: unknown) => `<span class="was">${esc(v)}</span>`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sourceOf = (step: RecordStep) => 'assign' in step ? step.assign : step.event;
const variableIdOf = (at: { scopeName?: string; variableName?: string }) => at.variableName ? `${at.scopeName ?? ''}·${at.variableName}` : undefined;

/** The tick class of a step: assign, load, miss, fail, commit, rollback or the write operation. */
export function stepKind(step: RecordStep): string {
  if ('assign' in step) { return 'assign'; }
  const e = step.event;
  if (e.kind === 'load') { return e.found ? 'load' : 'miss'; }
  return e.kind === 'write' && !e.ok ? 'fail' : e.operation;
}

/** Where the statement of a step is; a step with no source has none. */
export function stepPlace(step: RecordStep | undefined): RecordPlace | undefined {
  const at = step && sourceOf(step);
  return at?.file && at.line ? { file: at.file, line: at.line } : undefined;
}

/** Where the last event on a row up to step `n` is. */
// ponytail: matches the key the event carried, so a renamed row is found by its events before the rename only.
export function rowPlace(steps: RecordStep[], n: number, tableId: string, rowId: string): RecordPlace | undefined {
  for (let i = Math.min(n, steps.length - 1); i >= 0; i--) {
    const step = steps[i];
    if ('assign' in step || step.event.kind === 'transactionEnd' || !step.event.key) { continue; }
    if (tableIdOf(step.event) === tableId && rowIdOf(step.event.key) === rowId) { return stepPlace(step); }
  }
  return undefined;
}

export function renderTicks(steps: RecordStep[]): string {
  return steps.map((s, i) => {
    const kind = stepKind(s), line = sourceOf(s).line;
    return `<i class="${kind}" data-i="${i}" title="${kind}${line ? `, line ${line}` : ''}"></i>`;
  }).join('');
}

function describeAssign(c: CapturedValue): string {
  const target = `${bold(c.variableName)}.${esc(fieldName(c.field?.name ?? ''))}`;
  return c.fieldCaptureError
    ? `${target} is assigned in memory. Its value could not be read: ${esc(c.fieldCaptureError)}. The table is not touched.`
    : `${target} is assigned ${bold(c.fieldValue)} in memory. The table is not touched.`;
}

function describeLoad(e: RecordLoad, who: string, table: string): string {
  const unnamed = e.variableName ? '' : ' The runner names no variable for this load.';
  if (!e.found) {
    return (e.key ? `${who} asks for ${bold(keyText(e.key))}. ${table} has no such record.` : `${who} looks for a record of ${table} and finds none.`) + unnamed;
  }
  return `${who} loads ${e.key ? bold(keyText(e.key)) : 'a row'} from ${table}.${unnamed}`;
}

function describeWrite(e: RecordWrite, who: string, table: string): string {
  const row = e.key ? bold(keyText(e.key)) : '';
  let what: string;
  if (!e.key) {
    what = `${who} runs ${e.operation} on ${table}${e.rows === undefined ? '' : `: ${plural(e.rows, 'row')}`}. The events do not say which rows.`;
  } else if (!e.ok) {
    what = `The ${e.operation} of ${row} in ${table} reported an error${e.fields ? ', but the row was written.' : '. The table is not changed.'}`;
  } else if (e.operation === 'insert') {
    what = `${who} is inserted into ${table} as ${row}.`;
  } else if (e.operation === 'delete') {
    what = `${row} is deleted from ${table}.`;
  } else if (e.operation === 'rename') {
    what = `${row} of ${table} gets a new key.`;
  } else {
    what = `${who} is written to ${row} of ${table}.${e.fields?.length ? '' : ' No field changed.'}`;
  }
  return what + (e.runTrigger ? ' Triggers ran.' : '') + (e.incomplete ? ' The runner did not send every field of this write.' : '')
    + (e.captureError ? ` Not captured: ${esc(e.captureError)}.` : '');
}

function describeEnd(e: RecordTransactionEnd): string {
  const by = e.by ? ` (${esc(e.by)})` : '';
  if (e.operation === 'commit') { return `The transaction is committed${by}.`; }
  const n = e.undone?.length ?? 0;
  return `The transaction is rolled back${by}. ${plural(n, 'write')} of this test ${n === 1 ? 'is' : 'are'} undone.`
    + (e.undoneIncomplete ? ' The list of undone writes is not complete.' : '');
}

/** One sentence on what a step did, as HTML. */
export function describeStep(step: RecordStep): string {
  const at = sourceOf(step), iteration = at.iteration ? ` <span class="it">iteration ${at.iteration}</span>` : '';
  if ('assign' in step) { return describeAssign(step.assign) + iteration; }
  const e = step.event;
  if (e.kind === 'transactionEnd') { return describeEnd(e) + iteration; }
  const who = e.variableName ? bold(e.variableName) : 'A statement', table = `${esc(e.table.name)}${e.temporary ? ' (temporary)' : ''}`;
  return (e.kind === 'load' ? describeLoad(e, who, table) : describeWrite(e, who, table)) + iteration;
}

/** A tag per record variable, in one of three colours by the order the variables come in. */
function tagger(steps: RecordStep[]): (id: string, label: string, on: boolean) => string {
  const order = new Map<string, number>();
  for (const s of steps) {
    const id = variableIdOf(sourceOf(s));
    if (id && !order.has(id)) { order.set(id, order.size % 3); }
  }
  return (id, label, on) => `<span class="vtag v${order.get(id) ?? 2}${on ? ' on' : ''}">${esc(label)}</span>`;
}
type Tag = ReturnType<typeof tagger>;

function memoryBox(v: RecordVariableState, table: RecordTableState | undefined, now: boolean, tag: Tag): string {
  const names = new Map([...(table?.keyFields ?? []), ...(table?.fields ?? [])].map(f => [f.id, f.name]));
  const ids = [...new Set([...Object.keys(v.loaded), ...Object.keys(v.pending)].map(Number))];
  const rows = ids.map(id => {
    const p = v.pending[id];
    if (!p) { return `<div class="mrow"><span class="f">${esc(names.get(id) ?? `Field ${id}`)}</span><span class="mono muted">${esc(v.loaded[id])}</span></div>`; }
    const value = p.error ? `<span class="muted">not read: ${esc(p.error)}</span>` : esc(p.value);
    return `<div class="mrow pend"><span class="f">${esc(p.name)}</span><span class="mono">${'old' in p ? was(p.old) : ''}${value}</span></div>`;
  }).join('');
  const holds = v.key ? `holds <span class="mono">${esc(keyText(v.key))}</span>` : 'holds no record yet';
  const stale = v.stale ? '<span class="badge" title="The row was written or rolled back after this variable loaded or wrote it">table changed since load</span>' : '';
  const miss = !v.notFound ? '' : `<div class="empty">${v.notFound.key ? `Found nothing for ${esc(keyText(v.notFound.key))}.` : 'The last load found no record.'}</div>`;
  return `<div class="card mem${now ? ' now' : ''}"><h2>${tag(v.id, v.variableName, true)}<span class="sum">${holds}</span>${stale}</h2>`
    + (rows || '<div class="empty">No field value known.</div>') + miss + '</div>';
}

function tableRow(t: RecordTableState, r: RecordRowState, state: RecordState, mine: string | undefined, scope: string | undefined, tag: Tag): string {
  const live = r.status === 'live';
  const holds = (v: RecordVariableState) => live && v.tableId === t.id && v.rowId === r.id && (scope === undefined || v.scopeName === scope);
  const held = state.variables.some(v => v.id === mine && holds(v));
  const mark = r.status === 'deleted' ? '−' : r.status === 'rolledBack' ? '↶' : r.isNew ? '+' : '';
  const cells = t.fields.map(f => {
    const c = r.cells[f.id];
    if (!c && r.isNew) { return '<td class="unset" title="The insert did not name this field: it has its initial value"></td>'; }
    if (!c) { return '<td title="No event told this value">?</td>'; }
    const title = c.rolledBack ? ' title="A rollback took a write of this cell back"' : '';
    return `<td class="${[num(c.value), c.changed ? 'chg' : '', c.rolledBack ? 'rb' : ''].filter(Boolean).join(' ')}"${title}>${c.changed ? was(c.first) : ''}${esc(c.value)}</td>`;
  }).join('');
  // One tag per variable that loaded the row: its nth load. Filled when a variable of this routine holds the row now.
  const chips = Object.entries(r.loadedBy).map(([id, n]) => {
    const v = state.variables.find(x => x.id === id);
    return tag(id, `${v?.variableName ?? id} ${n[n.length - 1]}${n.length > 1 ? ` ×${n.length}` : ''}`, !!v && holds(v));
  }).join('') + (r.unnamedLoads ? `<span class="muted">${plural(r.unnamedLoads, 'load')} with no variable named </span>` : '');
  const status = r.status === 'deleted' ? 'deleted' : r.status === 'rolledBack' ? 'rolled back' : '';
  return `<tr class="${[live ? (r.isNew ? 'new' : '') : r.status.toLowerCase(), held ? 'held' : ''].filter(Boolean).join(' ')}" data-table="${esc(t.id)}" data-row="${esc(r.id)}" tabindex="0">`
    + `<td class="mark">${mark}</td>${r.key.map(k => `<td class="${num(k.value)}">${esc(k.value)}</td>`).join('')}${cells}<td class="state">${chips}${status}</td></tr>`;
}

function tableBox(t: RecordTableState, state: RecordState, past: RecordStep[], mine: string | undefined, scope: string | undefined, tag: Tag): string {
  const kinds = past.filter(s => 'event' in s && s.event.kind === 'write' && tableIdOf(s.event) === t.id).map(stepKind);
  const counts = [['insert', 'inserts'], ['modify', 'modifies'], ['delete', 'deletes']]
    .map(([one, many]) => ({ n: kinds.filter(k => k === one).length, one, many })).filter(c => c.n).map(c => plural(c.n, c.one, c.many));
  if (t.rows.some(r => r.status === 'rolledBack' || Object.values(r.cells).some(c => c.rolledBack))) { counts.push('rolled back'); }
  const first = t.rows[0];
  const head = `<th></th>${t.keyFields.map((k, i) => `<th${num(first?.key[i]?.value) ? ' class="num"' : ''}>${esc(k.name)}<span class="pk">PK</span></th>`).join('')}`
    + t.fields.map(f => `<th${t.rows.some(r => num(r.cells[f.id]?.value)) ? ' class="num"' : ''}>${esc(f.name)}</th>`).join('') + '<th title="The variables that loaded the row, each with the number of its load">Loaded by</th>';
  return `<div class="card tbl"><h2>${esc(t.table.name)}${t.temporary ? ' (temporary)' : ''}<span class="sum">${counts.join(' · ') || 'nothing written yet'}</span></h2>`
    + (t.rows.length
      ? `<table><thead><tr>${head}</tr></thead><tbody>${t.rows.map(r => tableRow(t, r, state, mine, scope, tag)).join('')}</tbody></table>`
      : '<div class="empty">No event has named a row of this table yet.</div>')
    + (t.rowsUnknown ? '<div class="empty">A write of many rows ran on this table. The events do not say which rows, so the rows above can be out of date.</div>' : '')
    + '</div>';
}

/** The page parts for step `n`. */
export function renderView(steps: RecordStep[], n: number): RecordView {
  n = Math.max(0, Math.min(steps.length - 1, Math.trunc(n)));
  const step = steps[n];
  if (!step) { return { n: 0, count: 0, what: '', mem: '', tables: '' }; }
  const state = recordStateAt(steps, n), at = sourceOf(step), mine = variableIdOf(at), tag = tagger(steps);
  // Memory: the record variables of the routine the step is in.
  const mem = state.variables.filter(v => at.scopeName === undefined || v.scopeName === at.scopeName)
    .map(v => memoryBox(v, state.tables.find(t => t.id === v.tableId), v.id === mine, tag)).join('');
  const past = steps.slice(0, n + 1);
  const tables = state.tables.map(t => tableBox(t, state, past, mine, at.scopeName, tag)).join('') || '<div class="empty">No table touched yet.</div>';
  return { n, count: steps.length, what: describeStep(step), mem, tables };
}

/** What the runner cut from the events of a test, as a sentence; empty when nothing. */
export function truncationNotice(test: TestRecordEvents): string {
  const cut = [test.recordEventsTruncated && 'writes', test.recordLoadsTruncated && 'loads', test.transactionEndsTruncated && 'transaction ends'].filter(Boolean);
  return cut.length ? `The runner cut the list of ${cut.join(', ')} of this test. Steps are missing, so the rows and values here can be wrong.` : '';
}

/** Why there is nothing to show. */
export function emptyMessage(test: TestRecordEvents | undefined, capable: boolean): string {
  if (!capable) { return 'This runner does not report record events, so I have nothing to show here. AL Runner 3.0.0-alpha.18 reports them.'; }
  if (!test) { return 'Run a test first. Then I can show what it did to its records.'; }
  if (!test.recordEvents) { return 'No record events came with this test. I ask for them on a run that captures values, not on a profile run.'; }
  return 'The runner reported no record statement of this test. Rows the test runner writes for itself are left out.';
}
