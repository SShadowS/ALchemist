import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { recordSteps, RecordStep } from '../../src/records/recordReplay';
import {
  describeStep, emptyMessage, renderTicks, renderView, rowPlace, stepKind, stepPlace, truncationNotice,
} from '../../src/records/recordTimelineView';
import { RecordTimelinePanel, RecordTimelineTest } from '../../src/records/recordTimelinePanel';
import { CapturedValue, RecordEvent, RecordLoad, RecordTransactionEnd, RecordWrite } from '../../src/execution/protocolV2Types';

// The alpha.18 run of Probe.al, one test per line.
const FIXTURE = path.resolve(__dirname, '../../../test/fixtures/record-events/probe-alpha18.ndjson');
const TESTS: RecordTimelineTest[] = fs.readFileSync(FIXTURE, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const probe = (method: string) => TESTS.find(t => t.name.endsWith(`.${method}`))!;
const at = (steps: RecordStep[], seq: number) => steps.findIndex(s => s.seq === seq);
const count = (html: string, part: string) => html.split(part).length - 1;

// Hand-made events on one table with key "No." (1) and the field Amount (3).
const TABLE = { id: 50100, name: 'Item' };
const key = (no: number) => [{ id: 1, name: 'No.', value: no }];
function write(seq: number, operation: RecordWrite['operation'], no: number | undefined, more: Partial<RecordWrite> = {}): { seq: number; event: RecordWrite } {
  return { seq, event: { seq, kind: 'write', operation, ok: true, runTrigger: false, table: TABLE, temporary: false,
    ...(no === undefined ? {} : { key: key(no) }), fields: [], scopeName: 'Run', variableName: 'A', file: 'C:/ws/X.al', line: seq + 10, ...more } };
}
function load(seq: number, no: number | undefined, more: Partial<RecordLoad> = {}): { seq: number; event: RecordLoad } {
  return { seq, event: { seq, kind: 'load', operation: 'load', found: true, table: TABLE, temporary: false,
    ...(no === undefined ? {} : { key: key(no) }), scopeName: 'Run', variableName: 'A', file: 'C:/ws/X.al', line: seq + 10, ...more } };
}
function end(seq: number, more: Partial<RecordTransactionEnd> = {}): { seq: number; event: RecordTransactionEnd } {
  return { seq, event: { seq, kind: 'transactionEnd', operation: 'rollback', by: 'assertError', file: 'C:/ws/X.al', line: seq + 10, ...more } };
}
function assign(seq: number, fieldValue: unknown, more: Partial<CapturedValue> = {}): { seq: number; assign: CapturedValue } {
  return { seq, assign: { seq, scopeName: 'Run', variableName: 'A', value: '1', statementId: seq, field: { id: 3, name: 'Amount' }, fieldValue, file: 'C:/ws/X.al', line: seq + 10, ...more } };
}

suite('record timeline: steps', () => {
  test('a tick is named after what the step did', () => {
    assert.strictEqual(stepKind(assign(0, 1)), 'assign');
    assert.strictEqual(stepKind(load(0, 1)), 'load');
    assert.strictEqual(stepKind(load(0, 1, { found: false })), 'miss');
    assert.strictEqual(stepKind(write(0, 'insert', 1)), 'insert');
    assert.strictEqual(stepKind(write(0, 'deleteAll', undefined)), 'deleteAll');
    assert.strictEqual(stepKind(write(0, 'modify', 1, { ok: false })), 'fail');
    assert.strictEqual(stepKind(end(0)), 'rollback');
    assert.strictEqual(stepKind(end(0, { operation: 'commit' })), 'commit');
  });

  test('one tick per step, with its number and line', () => {
    const steps = recordSteps(probe('ModifyInLoop'));
    const html = renderTicks(steps);
    assert.strictEqual(count(html, '<i '), steps.length);
    assert.ok(html.includes('<i class="insert" data-i="3" title="insert, line 25"></i>'), html);
    assert.strictEqual(count(html, 'class="miss"'), 1);
  });

  test('the place of a step is the file and line of its event or assignment', () => {
    assert.deepStrictEqual(stepPlace(write(4, 'insert', 1)), { file: 'C:/ws/X.al', line: 14 });
    assert.deepStrictEqual(stepPlace(assign(5, 1)), { file: 'C:/ws/X.al', line: 15 });
    assert.strictEqual(stepPlace(end(6, { file: undefined, line: undefined })), undefined);
  });

  test('the place of a row is its last event up to the playhead', () => {
    const steps = [write(0, 'insert', 1), write(1, 'insert', 2), load(2, 1), write(3, 'modify', 1)];
    assert.deepStrictEqual(rowPlace(steps, 3, '50100', '[1]'), { file: 'C:/ws/X.al', line: 13 });
    assert.deepStrictEqual(rowPlace(steps, 2, '50100', '[1]'), { file: 'C:/ws/X.al', line: 12 });
    assert.deepStrictEqual(rowPlace(steps, 3, '50100', '[2]'), { file: 'C:/ws/X.al', line: 11 });
    assert.strictEqual(rowPlace(steps, 3, '50100', '[9]'), undefined);
    assert.strictEqual(rowPlace(steps, 3, '50100:temp', '[1]'), undefined);
  });
});

suite('record timeline: what a step did', () => {
  test('an assignment names variable, field and value, and says the table is untouched', () => {
    const text = describeStep(assign(0, 500, { field: { id: 9, name: 'Unit Price' } }));
    assert.ok(text.includes('<b>A</b>.&quot;Unit Price&quot;'), text);
    assert.ok(text.includes('<b>500</b>'), text);
    assert.ok(text.includes('The table is not touched.'), text);
  });

  test('an assignment whose value could not be read says why', () => {
    const text = describeStep(assign(0, null, { fieldCaptureError: 'a Blob is not captured' }));
    assert.ok(text.includes('a Blob is not captured') && !text.includes('<b></b>'), text);
  });

  test('names from the runner are escaped', () => {
    const text = describeStep(load(0, 1, { variableName: '<img>', table: { id: 1, name: 'A&B' } }));
    assert.ok(text.includes('&lt;img&gt;') && text.includes('A&amp;B') && !text.includes('<img>'), text);
  });

  test('a load says which row, a failed one which key was asked for', () => {
    assert.ok(describeStep(load(0, 7)).includes('<b>A</b> loads <b>7</b> from Item.'));
    assert.ok(describeStep(load(0, 7, { found: false })).includes('<b>A</b> asks for <b>7</b>. Item has no such record.'));
    assert.ok(describeStep(load(0, undefined, { found: false })).includes('finds none'));
  });

  test('a load with no variable says the runner named none', () => {
    const text = describeStep(load(0, 7, { variableName: undefined }));
    assert.ok(text.includes('names no variable'), text);
  });

  test('each write says what happened to the row', () => {
    assert.ok(describeStep(write(0, 'insert', 1)).includes('<b>A</b> is inserted into Item as <b>1</b>.'));
    assert.ok(describeStep(write(0, 'modify', 1)).includes('No field changed.'));
    assert.ok(!describeStep(write(0, 'modify', 1, { fields: [{ id: 3, name: 'Amount', before: 1, after: 2 }] })).includes('No field changed.'));
    assert.ok(describeStep(write(0, 'delete', 1)).includes('<b>1</b> is deleted from Item.'));
    assert.ok(describeStep(write(0, 'insert', 1, { temporary: true })).includes('Item (temporary)'));
  });

  test('a write of many rows says how many and that the rows are not known', () => {
    const text = describeStep(write(0, 'deleteAll', undefined, { rows: 4, fields: undefined }));
    assert.ok(text.includes('deleteAll') && text.includes('4 rows') && text.includes('do not say which rows'), text);
  });

  test('a failed write says whether the row was written', () => {
    assert.ok(describeStep(write(0, 'modify', 1, { ok: false, fields: undefined })).includes('The table is not changed.'));
    assert.ok(describeStep(write(0, 'modify', 1, { ok: false })).includes('but the row was written'));
  });

  test('a write tells of triggers and of fields the runner left out', () => {
    const text = describeStep(write(0, 'insert', 1, { runTrigger: true, incomplete: true }));
    assert.ok(text.includes('Triggers ran.') && text.includes('did not send every field'), text);
  });

  test('a rollback counts the writes it took back', () => {
    assert.ok(describeStep(end(0, { undone: [3, 4] })).includes('rolled back (assertError). 2 writes'));
    assert.ok(describeStep(end(0, { undone: [3] })).includes('1 write of this test is undone'));
    assert.ok(describeStep(end(0, { undone: [3], undoneIncomplete: true })).includes('not complete'));
    assert.ok(describeStep(end(0, { operation: 'commit', by: 'statement' })).includes('committed (statement)'));
  });

  test('a step in a loop names its iteration', () => {
    assert.ok(describeStep(write(0, 'insert', 1, { iteration: 2 })).includes('<span class="it">iteration 2</span>'));
    assert.ok(!describeStep(write(0, 'insert', 1)).includes('class="it"'));
  });
});

suite('record timeline: tables and memory', () => {
  test('the view is clamped to the steps there are', () => {
    const steps = recordSteps(probe('ModifyInLoop'));
    assert.strictEqual(renderView(steps, 999).n, steps.length - 1);
    assert.strictEqual(renderView(steps, -5).n, 0);
    assert.strictEqual(renderView(steps, 2).count, steps.length);
  });

  test('key columns carry a PK tag, the other columns do not', () => {
    const { tables } = renderView(recordSteps(probe('ModifyInLoop')), 999);
    assert.ok(tables.includes('<th>Header No.<span class="pk">PK</span></th>'), tables);
    assert.ok(tables.includes('Line No.<span class="pk">PK</span></th>'), tables);
    assert.ok(/<th[^>]*>Amount<\/th>/.test(tables), tables);
    assert.strictEqual(count(tables, 'class="pk"'), 2);
  });

  test('a changed cell shows its first value struck before the value now', () => {
    const { tables } = renderView(recordSteps(probe('ModifyInLoop')), 999);
    assert.ok(tables.includes('<td class="num chg"><span class="was">100</span>90</td>'), tables);
    assert.strictEqual(count(tables, 'class="was"'), 3);
  });

  test('inserted rows are marked new, and the summary counts the writes', () => {
    const { tables } = renderView(recordSteps(probe('ModifyInLoop')), 999);
    assert.strictEqual(count(tables, '<tr class="new'), 3);
    assert.ok(tables.includes('3 inserts · 3 modifies'), tables);
  });

  test('a row carries a tag per variable that loaded it, filled for the one that holds it now', () => {
    const steps = recordSteps(probe('TwoCopiesRollback'));
    const { tables } = renderView(steps, at(steps, 12));
    assert.ok(tables.includes('Loaded by'), tables);
    assert.ok(/<span class="vtag v\d on">A 1<\/span><span class="vtag v\d on">B 1<\/span>/.test(tables), tables);
    const moved = renderView([load(0, 1), load(1, 2)], 1).tables;
    assert.ok(/<span class="vtag v\d">A 1<\/span>/.test(moved) && /<span class="vtag v\d on">A 2<\/span>/.test(moved), moved);
  });

  test('a tag is filled only for a variable of the routine the step is in', () => {
    const steps = recordSteps(probe('ModifyInLoop'));
    const { tables } = renderView(steps, 999);
    assert.strictEqual(count(tables, ' on">'), 1);
  });

  test('a tag counts the loads of one variable on one row', () => {
    const { tables } = renderView([load(0, 1), load(1, 2), load(2, 1)], 2);
    assert.ok(tables.includes('A 3 ×2'), tables);
  });

  test('a deleted row stays, struck, and a row is clickable by table and key', () => {
    const steps = recordSteps(probe('LoadsAndDeletes'));
    const { tables } = renderView(steps, 999);
    assert.strictEqual(count(tables, '<tr class="deleted'), 2);
    assert.ok(tables.includes('data-table="71001" data-row="[&quot;H2&quot;,1]"'), tables);
    assert.ok(tables.includes('2 deletes'), tables);
  });

  test('a rolled back insert stays, marked rolled back', () => {
    const steps = recordSteps(probe('RollbackUndoesInsert'));
    const { tables, mem } = renderView(steps, 999);
    assert.strictEqual(count(tables, '<tr class="rolledback'), 1);
    assert.ok(tables.includes('rolled back'), tables);
    assert.ok(mem.includes('Found nothing for H4, 1'), mem);
  });

  test('a cell no event told is a question mark', () => {
    const { tables } = renderView([write(0, 'insert', 1, { fields: [{ id: 3, name: 'Amount', after: 5 }] }), load(1, 2)], 1);
    assert.ok(tables.includes('>?</td>'), tables);
  });

  test('a field the insert of a new row did not name is an empty cell, not a question mark', () => {
    const { tables } = renderView([write(0, 'insert', 1, { fields: [{ id: 3, name: 'Amount', after: 5 }] }),
      write(1, 'insert', 2, { fields: [{ id: 4, name: 'Category', after: 'A' }] })], 1);
    assert.ok(!tables.includes('>?</td>'), tables);
    assert.strictEqual(count(tables, '<td class="unset" title="The insert did not name this field: it has its initial value"></td>'), 2);
  });

  test('a write of many rows leaves a note on the table', () => {
    const { tables } = renderView([write(0, 'insert', 1), write(1, 'modifyAll', undefined, { rows: 3, fields: undefined })], 1);
    assert.ok(tables.includes('do not say which rows'), tables);
    assert.ok(!renderView([write(0, 'insert', 1)], 0).tables.includes('do not say which rows'));
  });

  test('before any table is touched the view says so', () => {
    assert.ok(renderView([assign(0, 1), write(1, 'insert', 1)], 0).tables.includes('No table touched yet.'));
  });

  test('memory shows the variables of the routine the step is in', () => {
    const steps = recordSteps(probe('TwoCopiesRollback'));
    const inTest = renderView(steps, at(steps, 14)).mem;
    assert.strictEqual(count(inTest, 'class="card mem'), 2);
    assert.strictEqual(count(inTest, 'class="card mem now"'), 1);
    const inMake = renderView(steps, at(steps, 6)).mem;
    assert.strictEqual(count(inMake, 'class="card mem'), 1);
  });

  test('an assigned field is highlighted, with the value it replaces struck', () => {
    const steps = recordSteps(probe('TwoCopiesRollback'));
    const { mem } = renderView(steps, at(steps, 14));
    assert.ok(mem.includes('<div class="mrow pend"><span class="f">Amount</span><span class="mono"><span class="was">100</span>500</span></div>'), mem);
    assert.ok(mem.includes('holds <span class="mono">H3, 1</span>'), mem);
  });

  test('a variable whose row was written by another says the table changed', () => {
    const steps = recordSteps(probe('TwoCopiesRollback'));
    assert.strictEqual(count(renderView(steps, at(steps, 15)).mem, 'table changed since load'), 1);
    assert.strictEqual(count(renderView(steps, at(steps, 12)).mem, 'table changed since load'), 0);
  });

  test('a loaded value is shown muted, under the name the table knows', () => {
    const { mem } = renderView([write(0, 'insert', 1, { fields: [{ id: 3, name: 'Amount', after: 5 }] }), load(1, 1)], 1);
    assert.ok(mem.includes('<span class="f">Amount</span><span class="mono muted">5</span>'), mem);
  });

  test('a variable with nothing loaded says so', () => {
    const { mem } = renderView([load(0, undefined, { found: false })], 0);
    assert.ok(mem.includes('holds no record yet') && mem.includes('The last load found no record.'), mem);
  });
});

suite('record timeline: notices', () => {
  test('no notice when the runner cut nothing', () => {
    assert.strictEqual(truncationNotice(probe('ModifyInLoop')), '');
  });

  test('the notice names what the runner cut', () => {
    const text = truncationNotice({ recordLoadsTruncated: true, transactionEndsTruncated: true });
    assert.ok(text.includes('loads') && text.includes('transaction ends') && !text.includes('writes'), text);
    assert.ok(truncationNotice({ recordEventsTruncated: true }).includes('writes'));
  });

  test('the empty state says which of the reasons it is', () => {
    assert.ok(emptyMessage(probe('ModifyInLoop'), false).includes('does not report record events'));
    assert.ok(emptyMessage(undefined, true).includes('Run a test'));
    assert.ok(emptyMessage({}, true).includes('No record events came with this test'));
    assert.ok(emptyMessage({ recordEvents: [] }, true).includes('no record statement'));
  });
});

suite('RecordTimelinePanel', () => {
  const shown: Array<{ uri: { fsPath: string }; options: any }> = [];
  const original = vscode.window.showTextDocument;
  setup(() => {
    shown.length = 0;
    (vscode.window as any).showTextDocument = async (uri: any, options: any) => { shown.push({ uri, options }); return { setDecorations() {} }; };
  });
  teardown(() => { (vscode.window as any).showTextDocument = original; });
  const tick = () => new Promise(resolve => setImmediate(resolve));

  function open(test: RecordTimelineTest | undefined, capable = true, lineNow?: (file: string, line: number) => number | undefined) {
    const panel = new RecordTimelinePanel(lineNow);
    panel.show(test, capable);
    const webview = (panel as any).panel.webview;
    return { panel, html: () => webview.html as string, post: webview.__post as (msg: unknown) => void, sent: webview.__sent as any[] };
  }

  test('the page has a strict CSP, one nonce script, no inline handler and nothing remote', () => {
    const { panel, html } = open(probe('ModifyInLoop'));
    const csp = /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-([A-Za-z0-9]{32})';">/.exec(html());
    assert.ok(csp, 'CSP');
    assert.strictEqual(count(html(), '<script'), 1);
    assert.ok(html().includes(`<script nonce="${csp[1]}">`));
    assert.ok(!/\son\w+=/i.test(html()), 'no inline handler');
    assert.ok(!/https?:/.test(html()), 'nothing remote');
    panel.dispose();
  });

  test('it opens on the last step, with one tick per step and the test name', () => {
    const test = probe('ModifyInLoop'), steps = recordSteps(test);
    const { panel, html } = open(test);
    assert.strictEqual(count(html(), '<i class="'), steps.length);
    assert.ok(html().includes('Codeunit71003.ModifyInLoop'));
    assert.ok(html().includes(`${steps.length} of ${steps.length}`));
    assert.ok(html().includes('class="pk"'), 'the table is in the first paint');
    panel.dispose();
  });

  test('a step from the page is answered with its view, and its line is shown in the editor', async () => {
    const test = probe('ModifyInLoop'), steps = recordSteps(test);
    const { panel, post, sent } = open(test);
    post({ type: 'go', n: at(steps, 28) });
    await tick();
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].type, 'view');
    assert.strictEqual(sent[0].n, at(steps, 28));
    assert.ok(sent[0].tables.includes('<span class="was">100</span>90'));
    assert.strictEqual(shown.length, 1);
    assert.strictEqual(shown[0].uri.fsPath, 'C:/ws/Probe.al');
    assert.strictEqual(shown[0].options.selection.start.line, 36);
    assert.strictEqual(shown[0].options.preserveFocus, true);
    panel.dispose();
  });

  test('the line shown is where the statement is now, after the edits since the run', async () => {
    const test = probe('ModifyInLoop'), steps = recordSteps(test);
    const asked: Array<[string, number]> = [];
    const { panel, post } = open(test, true, (file, line) => { asked.push([file, line]); return line + 10; });
    post({ type: 'go', n: at(steps, 28) });
    await tick();
    assert.deepStrictEqual(asked, [['C:/ws/Probe.al', 37]]);
    assert.strictEqual(shown[0].options.selection.start.line, 46);
    panel.dispose();
  });

  test('a step whose line was deleted since the run moves nothing in the editor', async () => {
    const { panel, post, sent } = open(probe('ModifyInLoop'), true, () => undefined);
    post({ type: 'go', n: 0 });
    await tick();
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(shown.length, 0);
    panel.dispose();
  });

  test('a test with hundreds of steps gets ticks that all fit, and a click is read by its position', () => {
    const one = probe('ModifyInLoop');
    const many = { ...one, recordEvents: Array.from({ length: 40 }, () => one.recordEvents!).flat() };
    assert.ok(recordSteps(many).length > 300);
    const dense = open(many);
    assert.ok(dense.html().includes('<div id="scrub" class="dense"'));
    assert.ok(dense.html().includes('getBoundingClientRect'));
    assert.ok(!dense.html().includes("closest('#scrub i')"));
    dense.panel.dispose();
    const few = open(one);
    assert.ok(few.html().includes('<div id="scrub" role='));
    few.panel.dispose();
  });

  test('a new page takes the highlight of the old one off the editor', async () => {
    const cleared: unknown[][] = [];
    (vscode.window as any).showTextDocument = async () => ({ setDecorations(_type: unknown, ranges: unknown[]) { cleared.push(ranges); } });
    const { panel, post } = open(probe('ModifyInLoop'));
    post({ type: 'go', n: 0 });
    await tick();
    panel.update(undefined, true);
    assert.strictEqual(cleared.length, 2);
    assert.deepStrictEqual(cleared[1], []);
    panel.dispose();
  });

  test('a quiet step does not move the editor', async () => {
    const { panel, post, sent } = open(probe('ModifyInLoop'));
    post({ type: 'go', n: 0, quiet: true });
    await tick();
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(shown.length, 0);
    panel.dispose();
  });

  test('a click on a row shows the line of its last event', async () => {
    const test = probe('ModifyInLoop'), steps = recordSteps(test);
    const { panel, post } = open(test);
    post({ type: 'go', n: at(steps, 23), quiet: true });
    post({ type: 'row', table: '71001', row: '["H1",2]' });
    await tick();
    assert.strictEqual(shown.length, 1);
    assert.strictEqual(shown[0].options.selection.start.line, 24);
    panel.dispose();
  });

  test('a message that is not one of mine is ignored', async () => {
    const { panel, post, sent } = open(probe('ModifyInLoop'));
    for (const msg of [undefined, null, 'go', {}, { type: 'go' }, { type: 'go', n: '3' }, { type: 'row', table: 1 }, { type: 'other' }]) { post(msg); }
    await tick();
    assert.strictEqual(sent.length, 0);
    assert.strictEqual(shown.length, 0);
    panel.dispose();
  });

  test('a file that cannot be opened does not throw', async () => {
    (vscode.window as any).showTextDocument = async () => { throw new Error('gone'); };
    const { panel, post, sent } = open(probe('ModifyInLoop'));
    post({ type: 'go', n: 0 });
    await tick();
    assert.strictEqual(sent.length, 1);
    panel.dispose();
  });

  test('a runner without record events gets a plain page that says so', () => {
    const { panel, html } = open({ name: 'T' }, false);
    assert.ok(html().includes('does not report record events'));
    assert.ok(!html().includes('<script'));
    panel.dispose();
  });

  test('a test with no events gets a plain page, and one with only runner rows too', () => {
    const none = open({ name: 'T', recordEvents: [] });
    assert.ok(none.html().includes('no record statement'));
    none.panel.dispose();
    const onlyRunner = open({ name: 'T', recordEvents: probe('ModifyInLoop').recordEvents!.filter((e: RecordEvent) => e.inDependency) });
    assert.ok(onlyRunner.html().includes('no record statement'));
    onlyRunner.panel.dispose();
  });

  test('a cut list is said on the page', () => {
    const { panel, html } = open({ ...probe('ModifyInLoop'), recordLoadsTruncated: true });
    assert.ok(html().includes('class="notice"') && html().includes('loads'));
    panel.dispose();
    const whole = open(probe('ModifyInLoop'));
    assert.ok(!whole.html().includes('class="notice"'));
    whole.panel.dispose();
  });

  test('showing another test replaces the page and the steps', async () => {
    const { panel, html, post, sent } = open(probe('ModifyInLoop'));
    panel.show(probe('LoadsAndDeletes'), true);
    assert.ok(html().includes('Codeunit71003.LoadsAndDeletes'));
    post({ type: 'go', n: 999 });
    await tick();
    assert.strictEqual(sent[0].count, recordSteps(probe('LoadsAndDeletes')).length);
    panel.dispose();
  });

  test('showing the same test again keeps the page and the step', () => {
    const test = probe('ModifyInLoop');
    const { panel, html } = open(test);
    const before = html();
    panel.show(test, true);
    assert.strictEqual(html(), before);
    panel.dispose();
  });

  test('update changes an open panel and opens none', () => {
    const closed = new RecordTimelinePanel();
    closed.update(probe('ModifyInLoop'), true);
    assert.strictEqual((closed as any).panel, undefined);
    assert.strictEqual(closed.isOpen, false);
    closed.dispose();

    const { panel, html } = open(undefined);
    assert.strictEqual(panel.isOpen, true);
    panel.update(probe('LoadsAndDeletes'), true);
    assert.ok(html().includes('Codeunit71003.LoadsAndDeletes'));
    panel.dispose();
  });

  test('a step of the user is told to the host, a quiet one and a click on a row are not', async () => {
    const test = probe('ModifyInLoop'), told: RecordStep[] = [];
    const panel = new RecordTimelinePanel(undefined, step => { told.push(step); });
    panel.show(test, true);
    const post = (panel as any).panel.webview.__post as (msg: unknown) => void;
    post({ type: 'go', n: 2, quiet: true });
    post({ type: 'row', table: '71001', row: '["x"]' });
    assert.deepStrictEqual(told, []);
    post({ type: 'go', n: 3 });
    await tick();
    assert.deepStrictEqual(told, [recordSteps(test)[3]]);
    panel.dispose();
  });

  test('a panel opened again after it was closed shows the test again', () => {
    const test = probe('ModifyInLoop');
    const { panel } = open(test);
    (panel as any).panel.dispose();
    assert.strictEqual(panel.isOpen, false);
    panel.show(test, true);
    assert.ok(((panel as any).panel.webview.html as string).includes('Codeunit71003.ModifyInLoop'));
    panel.dispose();
  });
});
