// The record operations per routine in an AL Runner .alcpuprofile file. Pure: no vscode, no fs.

/** One routine and the record operations it made, summed over its call paths. `line` and `lines` are 0-based. */
export interface RoutineOps {
  file?: string;
  line: number;
  lines: number[];
  routine: string;
  objectType?: string;
  objectName?: string;
  ops: { name: string; count: number }[];
  total: number;
}

/** A path without the runner's `\\?\` prefix, as an editor has it: `\\?\UNC\server\share` is `\\server\share`. */
function plainPath(p: string): string {
  const m = /^[\\/]{2}\?[\\/](UNC[\\/])?/i.exec(p);
  if (!m) { return p; }
  return (m[1] ? p.slice(0, 2) : '') + p.slice(m[0].length);
}

/** The path of a `file:` url, the runner's `file:////%3F/C:/...` form included; undefined for any other url. */
export function profileFilePath(url: string): string | undefined {
  let p: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'file:') { return undefined; }
    p = decodeURIComponent(u.pathname);
  } catch { return undefined; }
  const plain = plainPath(p);
  if (plain !== p) { return plain; }
  return /^\/[A-Za-z]:/.test(p) ? p.slice(1) : p;
}

interface Node {
  id: number;
  callFrame: { functionName: string; url?: string; scriptId?: string; lineNumber?: number };
  children?: unknown;
  hitCount?: number;
  isSynthetic?: boolean;
  positionTicks?: { line?: unknown }[];
  applicationDefinition?: { objectType?: string; objectName?: string };
}

const isNode = (n: unknown): n is Node =>
  typeof (n as Partial<Node> | null)?.callFrame?.functionName === 'string';

/** Count largest first; a tie goes by name, so the order does not depend on the file. */
const byCount = (a: { name: string; count: number }, b: { name: string; count: number }) =>
  b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** Every routine with record operations: an operation is a synthetic node under a synthetic node, its routine the node above both. */
export function readProfile(json: unknown): RoutineOps[] {
  return readProfiles([json]);
}

/** As `readProfile`, over the files of one run: a routine several of them hold is one routine. */
export function readProfiles(jsons: unknown[]): RoutineOps[] {
  const routines = new Map<string, RoutineOps>();
  for (const json of jsons) { addProfile(routines, json); }
  const list = [...routines.values()];
  for (const r of list) { r.ops.sort(byCount); }
  return sortRoutines(list);
}

function addProfile(routines: Map<string, RoutineOps>, json: unknown): void {
  const raw = (json as { nodes?: unknown } | null | undefined)?.nodes;
  if (!Array.isArray(raw)) { return; }
  const nodes = raw.filter(isNode);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const parent = new Map<number, Node>();
  for (const n of nodes) {
    if (!Array.isArray(n.children)) { continue; }
    for (const c of n.children) { const child = byId.get(c as number); if (child) { parent.set(child.id, n); } }
  }

  for (const op of nodes) {
    const group = parent.get(op.id);
    const routine = group && parent.get(group.id);
    if (op.isSynthetic !== true || group?.isSynthetic !== true || !routine) { continue; }
    const f = routine.callFrame;
    const key = JSON.stringify([f.url, f.scriptId, f.lineNumber, f.functionName]);
    let r = routines.get(key);
    if (!r) {
      r = {
        file: profileFilePath(f.url ?? ''),
        line: typeof f.lineNumber === 'number' ? f.lineNumber : 0,
        lines: [],
        routine: f.functionName,
        objectType: routine.applicationDefinition?.objectType,
        objectName: routine.applicationDefinition?.objectName,
        ops: [],
        total: 0,
      };
      routines.set(key, r);
    }
    for (const t of Array.isArray(routine.positionTicks) ? routine.positionTicks : []) {
      if (typeof t?.line === 'number' && !r.lines.includes(t.line)) { r.lines.push(t.line); }
    }
    const count = typeof op.hitCount === 'number' ? op.hitCount : 0;
    const existing = r.ops.find(o => o.name === op.callFrame.functionName);
    if (existing) { existing.count += count; } else { r.ops.push({ name: op.callFrame.functionName, count }); }
    r.total += count;
  }
}

/** One statement line of a workspace file and the record operations it made. `line` is 0-based. */
export interface LineOps {
  file: string;
  line: number;
  ops: { name: string; count: number }[];
  total: number;
}

/**
 * The record operations per line, from `alRunner.recordOperations` of the files of one run (runners that list them).
 * Entries that differ only in filters, key or test are one operation. An entry without a file is skipped.
 */
export function readLineOps(jsons: unknown[]): LineOps[] {
  const lines = new Map<string, LineOps>();
  for (const json of jsons) {
    const raw = (json as { alRunner?: { recordOperations?: unknown } | null } | null | undefined)?.alRunner?.recordOperations;
    for (const e of Array.isArray(raw) ? raw as Array<Record<string, unknown> | null> : []) {
      if (typeof e?.file !== 'string' || !Number.isInteger(e.line) || (e.line as number) < 0 || !Number.isInteger(e.count)
        || typeof e.operation !== 'string' || typeof e.tableName !== 'string' || typeof e.temporary !== 'boolean') { continue; }
      const file = plainPath(e.file);
      const line = e.line as number;
      const key = JSON.stringify([file, line]);
      let l = lines.get(key);
      if (!l) { l = { file, line, ops: [], total: 0 }; lines.set(key, l); }
      const name = `${e.operation} "${e.tableName}"${e.temporary ? ' (temporary)' : ''}`;
      const existing = l.ops.find(o => o.name === name);
      if (existing) { existing.count += e.count as number; } else { l.ops.push({ name, count: e.count as number }); }
      l.total += e.count as number;
    }
  }
  const list = [...lines.values()];
  for (const l of list) { l.ops.sort(byCount); }
  return list.sort((a, b) => b.total - a.total || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}

/** Total largest first; a tie goes by routine name. */
export function sortRoutines(list: RoutineOps[]): RoutineOps[] {
  return list.sort((a, b) => byCount({ name: a.routine, count: a.total }, { name: b.routine, count: b.total }));
}
