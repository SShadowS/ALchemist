import * as assert from 'assert';
import * as vscode from 'vscode';
import { IterationStore } from '../../src/iteration/iterationStore';
import { IterationTablePanel } from '../../src/iteration/iterationTablePanel';
import { IterationData } from '../../src/iteration/types';

function loop(loopId: string, count: number, parent?: { loopId: string; iteration: number }): IterationData {
  return {
    loopId,
    sourceFile: 'Loop.al',
    loopLine: 9,
    loopEndLine: 12,
    parentLoopId: parent?.loopId ?? null,
    parentIteration: parent?.iteration ?? null,
    iterationCount: count,
    steps: Array.from({ length: count }, (_, i) => ({
      iteration: i + 1,
      capturedValues: [{ variableName: 'i', value: String(i + 1) }],
      messages: [],
      linesExecuted: [10],
    })),
  };
}

function open(loops: IterationData[], loopId: string): { panel: IterationTablePanel; webviewPanel: any; html: () => string } {
  const store = new IterationStore();
  store.load(loops, '/ws');
  const panel = new IterationTablePanel(store, vscode.Uri.file('/ext'));
  panel.show(loopId);
  const webviewPanel = (panel as any).panel;
  return { panel, webviewPanel, html: () => webviewPanel.webview.html };
}

suite('IterationTablePanel html', () => {
  test('has no inline event handlers', () => {
    const { panel, html } = open([loop('outer', 300), loop('inner', 2, { loopId: 'outer', iteration: 1 })], 'outer');
    assert.ok(!/onclick=/i.test(html()), 'outer table');
    panel.show('inner');
    assert.ok(!/onclick=/i.test(html()), 'nested table with breadcrumb');
    panel.dispose();
  });

  test('the columns are every variable of the loop, also one first captured in iteration 2', () => {
    const data = loop('0', 3);
    data.steps[1].capturedValues.push({ variableName: 'late', value: 'L2' });
    data.steps[2].capturedValues = [{ variableName: 'only3', value: 'O3' }];
    const { panel, html } = open([data], '0');
    const headers = (html().match(/<th>[^<]*<\/th>/g) ?? []).join('');
    assert.ok(headers.includes('<th>i</th><th>late</th><th>only3</th>'), headers);
    const rows = html().split('<tr ').slice(1);
    assert.ok(rows[0].includes('title="1"') && !rows[0].includes('L2'), 'iteration 1 has an empty cell for it');
    assert.ok(rows[1].includes('title="L2"'), rows[1]);
    assert.ok(rows[2].includes('title="O3"'), rows[2]);
    panel.dispose();
  });

  test('rows carry the iteration and the loop id', () => {
    const { panel, html } = open([loop('a&b', 3)], 'a&b');
    const rows = html().match(/<tr [^>]*data-iteration="\d+"[^>]*>/g) ?? [];
    assert.strictEqual(rows.length, 3);
    assert.ok(rows.every(r => r.includes('data-loop-id="a&amp;b"')), 'loop id is escaped on every row');
    assert.ok(rows[2].includes('data-iteration="3"'));
    panel.dispose();
  });

  test('the nested-loop link drills down by data attributes', () => {
    const { panel, html } = open([loop('outer', 2), loop('inner', 4, { loopId: 'outer', iteration: 2 })], 'outer');
    const links = html().match(/<a [^>]*data-action="drillDown"[^>]*>/g) ?? [];
    assert.strictEqual(links.length, 1);
    assert.ok(links[0].includes('data-loop-id="inner"'));
    panel.dispose();
  });

  test('the breadcrumb link drills back to the parent loop', () => {
    const { panel, html } = open([loop('outer', 2), loop('inner', 4, { loopId: 'outer', iteration: 2 })], 'inner');
    const crumb = /<div class="breadcrumb"><a [^>]*>/.exec(html());
    assert.ok(crumb, 'breadcrumb rendered');
    assert.ok(crumb[0].includes('data-action="drillDown"'));
    assert.ok(crumb[0].includes('data-loop-id="outer"'));
    panel.dispose();
  });

  test('the pagination link shows all, and only when rows are left out', () => {
    const big = open([loop('big', 201)], 'big');
    assert.ok(/<a [^>]*data-action="showAll"[^>]*>Show all<\/a>/.test(big.html()));
    big.panel.dispose();

    const small = open([loop('small', 200)], 'small');
    assert.ok(!small.html().includes('data-action="showAll"'));
    small.panel.dispose();
  });

  test('the CSP allows only the nonce script, and the script tag carries that nonce', () => {
    const { panel, html } = open([loop('0', 2)], '0');
    const csp = /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-([A-Za-z0-9]{32})';">/.exec(html());
    assert.ok(csp, 'CSP unchanged');
    assert.strictEqual((html().match(/<script/g) ?? []).length, 1);
    assert.ok(html().includes(`<script nonce="${csp[1]}">`));
    panel.dispose();
  });

  test('the script listens for clicks once, on the document', () => {
    const { panel, html } = open([loop('0', 2)], '0');
    assert.strictEqual((html().match(/addEventListener\('click'/g) ?? []).length, 1);
    panel.dispose();
  });

  test('messages from the webview drill down, show all and select a row', () => {
    const { panel, webviewPanel, html } = open([loop('outer', 201), loop('inner', 2, { loopId: 'outer', iteration: 1 })], 'outer');
    const post = webviewPanel.webview.__post as (msg: unknown) => void;

    post({ type: 'showAll' });
    assert.strictEqual((html().match(/data-iteration="/g) ?? []).length, 201);

    post({ type: 'selectIteration', loopId: 'outer', iteration: 2 });
    assert.ok(/<tr class="current"[^>]*data-iteration="2"/.test(html()));

    post({ type: 'drillDown', loopId: 'inner' });
    assert.ok(html().includes('class="breadcrumb"'));
    panel.dispose();
  });
});
