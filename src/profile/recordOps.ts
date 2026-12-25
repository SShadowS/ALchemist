// The record operations of the last profile run, per routine: the store, the lens, the hover and the list rows.
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { normalizePath, pathsEqual } from '../iteration/iterationViewSync';
import { LineOps, readLineOps, readProfiles, RoutineOps } from './profileReader';

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_HOVER_ROWS = 50;

/** The routines of the last profile run; memory only. */
export class ProfileStore {
  private list: RoutineOps[] = [];
  private lineList: LineOps[] = [];
  /** The files edited since the last profile run started. */
  private readonly edited = new Set<string>();
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  constructor(private readonly log: (line: string) => void) {}

  /** Replaces the store with the routines of `files`; no files leaves it as it is. */
  load(files: readonly string[]): void {
    if (files.length === 0) { return; }
    const jsons: unknown[] = [];
    for (const file of files) {
      try {
        // ponytail: reads the whole file into memory; a streaming reader if profiles over 50 MB matter
        if (fs.statSync(file).size > MAX_BYTES) {
          this.log(`Profile ${file} is over 50 MB, so its record operations are not listed.`);
          continue;
        }
        jsons.push(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch (err) {
        this.log(`Profile ${file} could not be read: ${(err as Error).message}`);
      }
    }
    // A file edited since the run started: its lines are of the text before the edit.
    const edited = (file: string | undefined) => file !== undefined && this.edited.has(normalizePath(file));
    this.list = readProfiles(jsons).filter(r => !edited(r.file));
    this.lineList = readLineOps(jsons).filter(l => !edited(l.file));
    this.emitter.fire();
  }

  /** A profile run starts: empties the store, and edits count from here. */
  begin(): void {
    this.edited.clear();
    this.clear();
  }

  routines(): readonly RoutineOps[] { return this.list; }

  /** The lines with record operations; empty when the runner did not list them. */
  lines(): readonly LineOps[] { return this.lineList; }

  linesOf(file: string): LineOps[] { return this.lineList.filter(l => pathsEqual(l.file, file)); }

  forFile(file: string): RoutineOps[] {
    return this.list.filter(r => r.file !== undefined && pathsEqual(r.file, file));
  }

  /** Drops the routines of an edited file: their lines may be off now. True when there were any. */
  dropFile(file: string): boolean {
    this.edited.add(normalizePath(file));
    const kept = this.list.filter(r => r.file === undefined || !pathsEqual(r.file, file));
    const keptLines = this.lineList.filter(l => !pathsEqual(l.file, file));
    if (kept.length === this.list.length && keptLines.length === this.lineList.length) { return false; }
    this.list = kept;
    this.lineList = keptLines;
    this.emitter.fire();
    return true;
  }

  clear(): void {
    this.list = [];
    this.lineList = [];
    this.emitter.fire();
  }
}

/** One lens per routine of the file, above its first statement. */
export function buildRecordOpLenses(store: ProfileStore, documentPath: string): vscode.CodeLens[] {
  return store.forFile(documentPath).map(r => new vscode.CodeLens(new vscode.Range(r.line, 0, r.line, 0), {
    title: `${r.total} record operation${r.total === 1 ? '' : 's'} in ${r.routine}`,
    command: 'alchemist.showRecordOperations',
    tooltip: 'Counted in the last profile run, for the whole routine. Operations on temporary records are counted too.',
  }));
}

export class RecordOpsCodeLensProvider implements vscode.CodeLensProvider {
  readonly onDidChangeCodeLenses: vscode.Event<void>;
  constructor(private readonly store: ProfileStore) { this.onDidChangeCodeLenses = store.onDidChange; }
  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    return buildRecordOpLenses(this.store, document.uri.fsPath);
  }
}

/**
 * In a file whose lines the runner listed: the operations of this line. Otherwise, on a routine's first statement
 * or a line of it that ran: its operations, for the whole routine.
 */
export function recordOpsHover(store: ProfileStore, documentPath: string, line: number): vscode.Hover | undefined {
  const lines = store.linesOf(documentPath);
  const r = lines.length > 0 ? undefined : store.forFile(documentPath).find(x => x.line === line || x.lines.includes(line));
  const ops = lines.length > 0 ? lines.find(l => l.line === line)?.ops : r?.ops;
  if (!ops) { return undefined; }
  const width = String(ops[0]?.count ?? 0).length;
  const rows = ops.slice(0, MAX_HOVER_ROWS).map(o => `${String(o.count).padStart(width)}  ${o.name}`);
  if (ops.length > MAX_HOVER_ROWS) { rows.push(`and ${ops.length - MAX_HOVER_ROWS} more`); }
  const md = new vscode.MarkdownString();
  md.appendMarkdown('**Record operations of ');
  md.appendText(r ? r.routine : 'this line');
  md.appendMarkdown(', last profile run**\n\n');
  md.appendCodeblock(rows.join('\n'), 'text');
  md.appendMarkdown('\n\nOn Business Central each of these is a database call, except those on a temporary record. AL Runner keeps the database in memory, so the times of this run are not Business Central\'s.');
  if (r) { md.appendMarkdown(' The counts are for the whole routine: AL Runner does not say which line made them.'); }
  return new vscode.Hover(md);
}

export class RecordOpsHoverProvider implements vscode.HoverProvider {
  constructor(private readonly store: ProfileStore) {}
  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    return recordOpsHover(this.store, document.uri.fsPath, position.line);
  }
}

/** A row of Show Record Operations. */
export interface RecordOpItem extends vscode.QuickPickItem { file?: string; line: number }

/** One row per line and operation where the runner listed the lines, per routine and operation elsewhere; most frequent first. */
export function recordOpItems(store: ProfileStore): RecordOpItem[] {
  const perLine = store.lines().flatMap(l => l.ops.map(o => ({
    label: `${o.count}  ${o.name}`,
    description: undefined as string | undefined,
    detail: `${path.basename(l.file)}:${l.line + 1}`,
    file: l.file,
    line: l.line,
    count: o.count,
  })));
  const perRoutine = store.routines()
    .filter(r => r.file === undefined || store.linesOf(r.file).length === 0)
    .flatMap(r => r.ops.map(o => ({
      label: `${o.count}  ${o.name}`,
      description: r.routine,
      detail: r.file ? `${path.basename(r.file)}:${r.line + 1}` : 'not in a file of this workspace',
      file: r.file,
      line: r.line,
      count: o.count,
    })));
  return [...perLine, ...perRoutine]
    .sort((a, b) => b.count - a.count)
    .map(({ count: _count, ...item }) => item);
}
