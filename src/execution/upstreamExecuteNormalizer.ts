// Turns an `execute` response into what the editor, the table and the log read.
// The runner sends per-test `loops[]`, and flat `capturedValues` and `messages`
// records tagged with `loop` and `iteration`. Runs on the raw response.
import { CapturedValue as CapturedValueV1 } from '../runner/outputParser';
import { CapturedValue, TestRecordEvents, UpstreamLoop, UpstreamMessage } from './protocolV2Types';
import { captureErrorText, shownCapture, v2ToV1Captured } from './captureValueAdapter';
import { IterationData } from '../iteration/types';

/** 'upstream': the response carries loops. 'none': iteration tracking was off. */
export type ExecuteShape = 'upstream' | 'none';

export interface NormalizedExecute {
  shape: ExecuteShape;
  iterations: IterationData[];
  /** Aggregate legacy projection for show-all hover / inline capture rendering. */
  capturedValues: CapturedValueV1[];
  /** Aggregate legacy text projection for OutputChannel / inline messages. */
  messages: string[];
  /** Retained upstream message records so exact placement (statementId) is possible later. */
  structuredMessages: UpstreamMessage[];
  /** Bundle scopes whose loops could not be tracked (upstream); surfaced as a diagnostic. */
  unresolvedScopes: string[];
}

/** Canonical value rendering. Never equates a capture error with a genuine null. */
export function toDisplayValue(cv: Pick<CapturedValue, 'value' | 'captureError'>): string {
  if (cv.captureError != null) return captureErrorText(cv.captureError);
  const v = cv.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v) ?? '';
  } catch {
    return Object.prototype.toString.call(v);
  }
}

type Tagged = { loop?: number; iteration?: number };

/** The tagged records of a flat series by `loop:iteration`, in order; one pass. */
function byIteration<T extends Tagged>(items: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const loop = item.loop;
    if (loop === undefined || loop === null) { continue; }
    const key = `${loop}:${item.iteration}`;
    const group = groups.get(key);
    if (group) { group.push(item); } else { groups.set(key, [item]); }
  }
  return groups;
}

/** The loops of one test as the store takes them; the flat series are grouped once, not once per iteration. */
export function adaptUpstreamLoops(loops: UpstreamLoop[], caps: CapturedValue[], msgs: UpstreamMessage[]): IterationData[] {
  const capGroups = byIteration(caps);
  const msgGroups = byIteration(msgs);
  return loops.map((l) => adaptGrouped(l, capGroups, msgGroups));
}

/** One loop as the store takes it: the flat series filtered on this loop's id and each iteration's index. */
export function adaptUpstreamLoop(loop: UpstreamLoop, caps: CapturedValue[], msgs: UpstreamMessage[]): IterationData {
  return adaptUpstreamLoops([loop], caps, msgs)[0];
}

function adaptGrouped(
  loop: UpstreamLoop,
  caps: Map<string, CapturedValue[]>,
  msgs: Map<string, UpstreamMessage[]>,
): IterationData {
  const steps = (loop.iterations ?? []).map((it) => {
    const key = `${loop.id}:${it.index}`;
    const own = msgs.get(key) ?? [];
    return {
      iteration: it.index,
      // The tags decide, not the scope: a callee's capture with this loop's tag belongs here.
      capturedValues: (caps.get(key) ?? [])
        .map(shownCapture)
        .map((cv) => ({
          variableName: cv.variableName,
          value: toDisplayValue(cv),
          scopeName: cv.scopeName,
          statementId: cv.statementId,
        })),
      messages: own.map((m) => m.text),
      messageRecords: own.map((m) => ({ text: m.text, scopeName: m.scopeName, statementId: m.statementId })),
      linesExecuted: it.lines ?? [],
      statementsExecuted: it.statements ?? [],
    };
  });

  return {
    loopId: String(loop.id),
    sourceFile: loop.file,
    loopLine: loop.line,
    loopEndLine: loop.endLine,
    parentLoopId: loop.parentLoop != null ? String(loop.parentLoop) : null,
    parentIteration: loop.parentIteration ?? null,
    iterationCount: loop.iterationCount ?? 0,
    unsegmentable: loop.unsegmentable ?? null,
    closedBy: loop.closedBy ?? null,
    steps,
  };
}

/** The record event kinds this client reads, and the operations of each. */
const RECORD_OPERATIONS = new Map<string, ReadonlySet<string>>([
  ['write', new Set(['insert', 'modify', 'delete', 'rename', 'modifyAll', 'deleteAll', 'truncate'])],
  ['load', new Set(['load'])],
  ['transactionEnd', new Set(['commit', 'rollback'])],
]);

const RECORD_TRUNCATION_FLAGS = ['recordEventsTruncated', 'recordLoadsTruncated', 'transactionEndsTruncated'] as const;

/** The record events of one test line and its truncation flags; a kind or operation not known here is skipped. Nothing when the line has no array. */
export function recordEventsOf(test: any): TestRecordEvents {
  if (!Array.isArray(test?.recordEvents)) { return {}; }
  const kept: TestRecordEvents = {
    recordEvents: test.recordEvents.filter((e: any) => RECORD_OPERATIONS.get(e?.kind)?.has(e.operation)),
  };
  for (const flag of RECORD_TRUNCATION_FLAGS) {
    if (test[flag] === true) { kept[flag] = true; }
  }
  return kept;
}

function isUpstreamTest(t: any): boolean {
  return t != null && Array.isArray(t.loops);
}

/** The text of a message, sent as a string or as a record. */
function messageText(m: any): string {
  return typeof m === 'string' ? m : (m?.text ?? '');
}

export function normalizeExecuteResponse(response: any): NormalizedExecute {
  const rawTests: any[] = Array.isArray(response?.tests) ? response.tests : [];
  const upstreamTests = rawTests.filter(isUpstreamTest);

  if (upstreamTests.length > 0) {
    const structuredMessages: UpstreamMessage[] = Array.isArray(response?.messages)
      ? response.messages.filter((m: any) => m != null && typeof m === 'object')
      : [];
    const msgGroups = byIteration(structuredMessages);
    const iterations = upstreamTests.flatMap((t) => {
      const capGroups = byIteration((t.capturedValues ?? []) as CapturedValue[]);
      return (t.loops as UpstreamLoop[]).map((l) => adaptGrouped(l, capGroups, msgGroups));
    });
    const capturedValues = upstreamTests.flatMap((t) =>
      ((t.capturedValues ?? []) as CapturedValue[]).map((cv) => ({
        ...v2ToV1Captured(cv),
        value: toDisplayValue(shownCapture(cv)), // canonical: null vs captureError vs number/bool
      })),
    );
    const messages = (Array.isArray(response?.messages) ? response.messages : []).map(messageText);
    const unresolvedScopes = upstreamTests.flatMap((t) =>
      Array.isArray(t.unresolvedScopes) ? (t.unresolvedScopes as string[]) : [],
    );
    return { shape: 'upstream', iterations, capturedValues, messages, structuredMessages, unresolvedScopes };
  }

  return {
    shape: 'none',
    iterations: [],
    capturedValues: (response?.capturedValues ?? []) as CapturedValueV1[],
    messages: (Array.isArray(response?.messages) ? response.messages : []).map(messageText),
    structuredMessages: [],
    unresolvedScopes: [],
  };
}
