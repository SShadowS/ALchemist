// The record view of one test: a scrubber over its record statements, with the variables and tables after each.
// The code stays in the editor; a step or a row shows its line there.
import * as vscode from 'vscode';
import { CapturedValue, TestRecordEvents } from '../execution/protocolV2Types';
import { RecordStep, recordSteps } from './recordReplay';
import { RecordPlace, RecordView, emptyMessage, renderTicks, renderView, rowPlace, stepPlace, truncationNotice } from './recordTimelineView';
import { escapeHtml, getNonce } from '../webviewHtml';

export type RecordTimelineTest = TestRecordEvents & { name: string; capturedValues?: CapturedValue[] };

export class RecordTimelinePanel {
  private panel: vscode.WebviewPanel | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly highlight = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground'),
  });
  private highlighted: vscode.TextEditor | undefined;
  private steps: RecordStep[] = [];
  private current = 0;
  private reveals = 0;
  /** What the page was last written from. */
  private shown: { test: RecordTimelineTest | undefined; capable: boolean } | undefined;

  /**
   * `lineNow`: where a 1-based line of the run is in the file as it is now; undefined when it was deleted.
   * `onStep`: the user went to a step.
   */
  constructor(
    private readonly lineNow: (file: string, line: number) => number | undefined = (_file, line) => line,
    private readonly onStep: (step: RecordStep) => void = () => {},
  ) {}

  get isOpen(): boolean { return this.panel !== undefined; }

  /** Shows the record statements of a test; `capable` is whether the runner reports record events at all. */
  show(test: RecordTimelineTest | undefined, capable: boolean): void {
    if (this.panel) {
      this.panel.reveal(undefined, true);
    } else {
      this.attach(vscode.window.createWebviewPanel('alchemistRecordTimeline', 'ALchemist: Records', vscode.ViewColumn.Beside, { enableScripts: true }));
    }
    this.update(test, capable);
  }

  /** Writes the page of an open panel. The same test again keeps the page and its step. */
  update(test: RecordTimelineTest | undefined, capable: boolean): void {
    if (!this.panel || (this.shown && this.shown.test === test && this.shown.capable === capable)) { return; }
    this.shown = { test, capable };
    // The highlighted line was of the page that goes.
    this.reveals++;
    this.clearHighlight();
    this.steps = test ? recordSteps(test) : [];
    this.current = this.steps.length - 1;
    const notice = test ? truncationNotice(test) : '';
    this.panel.webview.html = this.steps.length && test
      ? page(test.name, notice, renderTicks(this.steps), renderView(this.steps, this.current))
      : placeholder(emptyMessage(test, capable), notice);
  }

  private attach(panel: vscode.WebviewPanel): void {
    this.panel = panel;
    panel.onDidDispose(() => {
      this.panel = undefined;
      this.shown = undefined;
      this.steps = [];
      this.clearHighlight();
    }, null, this.disposables);
    panel.webview.onDidReceiveMessage((msg: unknown) => this.receive(msg), null, this.disposables);
  }

  /** A message of the page: `go` to a step, or a click on a `row`. */
  private receive(msg: unknown): void {
    if (!this.panel || !this.steps.length || typeof msg !== 'object' || msg === null) { return; }
    const m = msg as { type?: unknown; n?: unknown; quiet?: unknown; table?: unknown; row?: unknown };
    if (m.type === 'go' && typeof m.n === 'number' && Number.isFinite(m.n)) {
      const view = renderView(this.steps, m.n);
      this.current = view.n;
      void this.panel.webview.postMessage({ type: 'view', ...view });
      if (m.quiet !== true) {
        this.onStep(this.steps[view.n]);
        void this.reveal(stepPlace(this.steps[view.n]));
      }
    } else if (m.type === 'row' && typeof m.table === 'string' && typeof m.row === 'string') {
      void this.reveal(rowPlace(this.steps, this.current, m.table, m.row));
    }
  }

  /** Shows the line in an editor next to the panel and highlights it. Focus stays in the panel, so the keys keep stepping. */
  private async reveal(place: RecordPlace | undefined): Promise<void> {
    // A line deleted since the run has no place to show.
    const line = place && this.lineNow(place.file, place.line);
    if (!place || line === undefined) { return; }
    const turn = ++this.reveals;
    const uri = vscode.Uri.file(place.file), range = new vscode.Range(line - 1, 0, line - 1, 0);
    const editors = vscode.window.visibleTextEditors;
    const viewColumn = (editors.find(e => e.document.uri.toString() === uri.toString()) ?? editors[0])?.viewColumn
      ?? (this.panel?.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Beside : vscode.ViewColumn.One);
    try {
      const editor = await vscode.window.showTextDocument(uri, { selection: range, preserveFocus: true, viewColumn });
      // A newer step was shown while this file opened.
      if (turn !== this.reveals) { return; }
      this.clearHighlight();
      editor.setDecorations(this.highlight, [range]);
      this.highlighted = editor;
    } catch {
      // Deleted or moved since the run; the panel still shows the step.
    }
  }

  private clearHighlight(): void {
    this.highlighted?.setDecorations(this.highlight, []);
    this.highlighted = undefined;
  }

  dispose(): void {
    this.panel?.dispose();
    this.clearHighlight();
    this.highlight.dispose();
    for (const d of this.disposables) { d.dispose(); }
  }
}

const CSS = `
  body {
    --fg: var(--vscode-foreground); --muted: var(--vscode-descriptionForeground);
    --border: var(--vscode-editorWidget-border, var(--vscode-contrastBorder, rgba(128,128,128,.35)));
    --accent: var(--vscode-charts-blue); --read: var(--vscode-charts-purple); --ok: var(--vscode-charts-green);
    --mod: var(--vscode-charts-yellow); --bad: var(--vscode-charts-red);
    --mono: var(--vscode-editor-font-family, monospace);
    color: var(--fg); background: var(--vscode-editor-background);
    font-family: var(--vscode-font-family); font-size: var(--vscode-font-size, 13px); line-height: 1.45; margin: 0; padding: 0 14px 14px;
  }
  * { box-sizing: border-box; }
  .muted { color: var(--muted); }
  .mono, td { font-family: var(--mono); }
  button { font: inherit; color: var(--vscode-button-secondaryForeground, var(--fg)); background: var(--vscode-button-secondaryBackground, transparent); border: 1px solid var(--border); border-radius: 3px; padding: 2px 10px; cursor: pointer; }
  button:hover { border-color: var(--vscode-focusBorder); }
  :focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 1px; }
  .head { padding: 10px 0 2px; display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
  .head h1 { font-size: 14px; margin: 0; font-weight: 600; }
  .controls { position: sticky; top: 0; z-index: 1; background: var(--vscode-editor-background); padding: 7px 0; display: flex; gap: 6px; align-items: center; border-bottom: 1px solid var(--border); }
  #scrub { flex: 1; display: flex; height: 22px; margin: 0 8px; cursor: pointer; align-items: flex-end; min-width: 60px; overflow: hidden; }
  #scrub i { flex: 1 1 0; margin-left: 1px; border-radius: 1px; background: var(--border); height: 8px; min-width: 0; }
  #scrub.dense i { margin-left: 0; border-radius: 0; }
  #scrub i.assign { background: var(--accent); height: 12px; } #scrub i.load { background: var(--read); height: 12px; }
  #scrub i.miss { background: transparent; border: 1.5px solid var(--read); height: 12px; }
  #scrub i.insert { background: var(--ok); height: 22px; } #scrub i.delete, #scrub i.deleteAll, #scrub i.truncate { background: var(--bad); height: 22px; }
  #scrub i.modify, #scrub i.modifyAll, #scrub i.rename { background: var(--mod); height: 22px; }
  #scrub i.fail { background: transparent; border: 2px solid var(--bad); height: 22px; }
  #scrub i.commit { background: var(--muted); height: 16px; }
  #scrub i.rollback { background: repeating-linear-gradient(45deg, var(--bad), var(--bad) 3px, transparent 3px, transparent 6px); height: 22px; }
  #scrub i.future { opacity: .3; } #scrub i.cur { outline: 2px solid var(--fg); outline-offset: 1px; }
  .legend { font-size: 11px; color: var(--muted); display: flex; gap: 10px; flex-wrap: wrap; padding: 4px 0; }
  .sw { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 4px; }
  .notice { margin: 8px 0 0; padding: 5px 10px; border: 1px solid var(--mod); border-radius: 4px; }
  .what { padding: 6px 0 2px; min-height: 26px; }
  .it { color: var(--accent); font-size: 11px; border: 1px solid var(--accent); border-radius: 8px; padding: 0 6px; margin-left: 6px; white-space: nowrap; }
  .mems { display: flex; gap: 10px; margin: 6px 0 4px; flex-wrap: wrap; }
  .card { border: 1px solid var(--border); border-radius: 6px; overflow-x: auto; }
  .card.mem { border-style: dashed; flex: 1 1 220px; opacity: .65; } .card.mem.now { opacity: 1; border-color: var(--muted); }
  .card.tbl { margin: 8px 0; }
  .card h2 { margin: 0; padding: 7px 12px; font-size: 13px; font-weight: 600; border-bottom: 1px solid var(--border); display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
  .card.mem h2 { border-bottom-style: dashed; }
  .card h2 .sum { font-weight: 400; font-size: 12px; color: var(--muted); } .card h2 .sum .mono { color: var(--fg); }
  .badge { font-size: 11px; font-weight: 400; border: 1px solid var(--mod); color: var(--mod); border-radius: 3px; padding: 0 5px; }
  .mrow { display: flex; gap: 14px; padding: 4px 12px; align-items: baseline; border-bottom: 1px dashed var(--border); }
  .mrow:last-child { border-bottom: 0; }
  .mrow .f { flex: 0 0 110px; color: var(--muted); }
  .mrow.pend { background: color-mix(in srgb, var(--accent) 18%, transparent); }
  .was { text-decoration: line-through; color: var(--muted); margin-right: 8px; }
  table { border-collapse: collapse; width: 100%; }
  td, th { padding: 5px 8px; text-align: left; border-bottom: 1px solid var(--border); white-space: nowrap; }
  tbody tr { cursor: pointer; } tbody tr:hover { background: var(--vscode-list-hoverBackground); }
  tbody tr:last-child td { border-bottom: 0; }
  th { font-weight: 600; color: var(--muted); font-size: 11px; }
  th .pk { border: 1px solid var(--muted); border-radius: 3px; font-size: 9px; padding: 0 3px; margin-left: 5px; font-weight: 400; }
  td.num, th.num { text-align: right; }
  td.mark { width: 26px; padding: 0 0 0 10px; font-weight: 700; font-family: inherit; }
  td.state { font-family: inherit; font-size: 11px; color: var(--muted); }
  tr.new td.mark { color: var(--ok); box-shadow: inset 3px 0 0 var(--ok); }
  tr.deleted td, tr.rolledback td { text-decoration: line-through; color: var(--muted); }
  tr.deleted td.mark { color: var(--bad); box-shadow: inset 3px 0 0 var(--bad); text-decoration: none; }
  tr.deleted td.state, tr.rolledback td.state { text-decoration: none; }
  tr.rolledback td.mark { box-shadow: inset 3px 0 0 var(--muted); text-decoration: none; }
  td.chg { background: color-mix(in srgb, var(--mod) 20%, transparent); }
  td.rb { box-shadow: inset 0 -2px 0 var(--bad); }
  tr.held td { box-shadow: inset 0 1px 0 var(--read), inset 0 -1px 0 var(--read); }
  .vtag { display: inline-block; border: 1px solid var(--c); color: var(--c); border-radius: 8px; padding: 0 7px; font-size: 11px; line-height: 16px; margin-right: 5px; font-family: var(--vscode-font-family); }
  .vtag.on { background: var(--c); color: var(--vscode-editor-background); font-weight: 600; }
  .v0 { --c: var(--vscode-terminal-ansiCyan, var(--fg)); } .v1 { --c: var(--vscode-terminal-ansiMagenta, var(--fg)); } .v2 { --c: var(--fg); }
  .empty { padding: 7px 12px; color: var(--muted); font-size: 12px; }
  .foot { padding: 10px 0 0; color: var(--muted); font-size: 11px; }
`;

const csp = (script: string) => `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';${script}">`;
const noticeHtml = (notice: string) => notice ? `<div class="notice" role="status">${escapeHtml(notice)}</div>` : '';

/** A page with one message, for when there is nothing to step through. */
function placeholder(message: string, notice: string): string {
  return `<!DOCTYPE html><html lang="en"><head>${csp('')}<style>${CSS}</style></head>`
    + `<body><div class="head"><h1>Records</h1></div>${noticeHtml(notice)}<p class="muted">${escapeHtml(message)}</p></body></html>`;
}

/** Above this many steps the ticks get no gap: a gap per tick alone would be wider than the scrubber. */
const DENSE_TICKS = 100;

const LEGEND = [['assign', '--accent'], ['load', '--read'], ['insert', '--ok'], ['modify', '--mod'], ['delete', '--bad']]
  .map(([name, color]) => `<span><span class="sw" style="background:var(${color})"></span>${name}</span>`).join('');

function page(testName: string, notice: string, ticks: string, view: RecordView): string {
  const nonce = getNonce();
  return `<!DOCTYPE html>
<html lang="en">
<head>
${csp(` script-src 'nonce-${nonce}';`)}
<style>${CSS}</style>
</head>
<body>
  <div class="head"><h1>Records</h1><span class="mono">${escapeHtml(testName)}</span></div>
  <div class="controls">
    <button data-go="first" title="First step" aria-label="First step">«</button><button data-go="prev" title="Step back (Left)" aria-label="Step back">‹</button>
    <button id="play" title="Play (Space)">Play</button>
    <button data-go="next" title="Step forward (Right)" aria-label="Step forward">›</button><button data-go="last" title="Last step" aria-label="Last step">»</button>
    <div id="scrub"${view.count > DENSE_TICKS ? ' class="dense"' : ''} role="slider" tabindex="0" aria-label="Record statement" aria-valuemin="1" aria-valuemax="${view.count}" aria-valuenow="${view.n + 1}">${ticks}</div>
    <span class="muted" id="pos">${view.n + 1} of ${view.count}</span>
  </div>
  <div class="legend">${LEGEND}<span>Left and Right step, Space plays. A step or a row shows its line in the editor.</span></div>
  ${noticeHtml(notice)}
  <div class="what" id="what" aria-live="polite">${view.what}</div>
  <div class="mems" id="mem">${view.mem}</div>
  <div id="tbl">${view.tables}</div>
  <div class="foot">Dashed boxes: record variables in memory. Solid boxes: tables. Grey values in a variable were loaded; highlighted ones are assigned and not written yet. A table shows only the rows an event of this test named; rows left by an earlier test are not listed.</div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const KEY = ${JSON.stringify(`${testName}#${view.count}`).replace(/</g, '\\u003c')}, count = ${view.count};
    let cur = ${view.n}, asked = cur, timer = null, drag = false;
    const $ = function(id) { return document.getElementById(id); };
    const ticks = document.querySelectorAll('#scrub i');

    function mark() {
      ticks.forEach(function(t, n) { t.classList.toggle('cur', n === cur); t.classList.toggle('future', n > cur); });
      $('pos').textContent = (cur + 1) + ' of ' + count;
      $('scrub').setAttribute('aria-valuenow', String(cur + 1));
    }
    // The extension renders a step and answers with a 'view'.
    function go(n, quiet) {
      asked = Math.max(0, Math.min(count - 1, n));
      vscode.postMessage({ type: 'go', n: asked, quiet: !!quiet });
    }
    function stop() { clearInterval(timer); timer = null; $('play').textContent = 'Play'; }
    function play() {
      if (timer) { return stop(); }
      if (cur === count - 1) { go(0); }
      $('play').textContent = 'Pause';
      timer = setInterval(function() { if (cur >= count - 1) { stop(); } else { go(cur + 1); } }, 600);
    }

    window.addEventListener('message', function(e) {
      const m = e.data;
      if (!m || m.type !== 'view') { return; }
      cur = m.n;
      $('what').innerHTML = m.what; $('mem').innerHTML = m.mem; $('tbl').innerHTML = m.tables;
      mark();
      vscode.setState({ key: KEY, cur: cur });
    });

    // The ticks are equally wide, so the place of the mouse names the step, also for ticks too thin to hit.
    function seek(e, moving) {
      const box = $('scrub').getBoundingClientRect();
      const n = Math.max(0, Math.min(count - 1, Math.floor((e.clientX - box.left) / box.width * count)));
      if (!(moving && n === asked)) { go(n); }
    }
    $('scrub').addEventListener('mousedown', function(e) { drag = true; seek(e, false); });
    $('scrub').addEventListener('mousemove', function(e) { if (drag) { seek(e, true); } });
    window.addEventListener('mouseup', function() { drag = false; });

    document.addEventListener('click', function(e) {
      const b = e.target.closest('[data-go]');
      if (b) { go({ first: 0, last: count - 1, prev: cur - 1, next: cur + 1 }[b.dataset.go]); return; }
      if (e.target.closest('#play')) { play(); return; }
      const row = e.target.closest('tr[data-row]');
      if (row) { vscode.postMessage({ type: 'row', table: row.dataset.table, row: row.dataset.row }); }
    });

    document.addEventListener('keydown', function(e) {
      const act = { ArrowLeft: function() { go(cur - 1); }, ArrowRight: function() { go(cur + 1); }, Home: function() { go(0); }, End: function() { go(count - 1); } }[e.key];
      if (act) { e.preventDefault(); act(); }
      else if (e.key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); play(); }
      else if (e.key === 'Enter' && e.target.matches('tr[data-row]')) { e.target.click(); }
    });

    mark();
    // The page was hidden and is built again: back to the step it was on.
    const saved = vscode.getState();
    if (saved && saved.key === KEY && saved.cur !== cur) { go(saved.cur, true); }
  </script>
</body>
</html>`;
}
