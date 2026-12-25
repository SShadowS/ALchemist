import * as assert from 'assert';
import {
  normalizeExecuteResponse,
  adaptUpstreamLoop,
  toDisplayValue,
  recordEventsOf,
} from '../../src/execution/upstreamExecuteNormalizer';
import { UpstreamLoop, UpstreamMessage, CapturedValue } from '../../src/execution/protocolV2Types';

function loop(partial: Partial<UpstreamLoop> & { id: number }): UpstreamLoop {
  return {
    scope: 'OnRun', file: 'src/X.al', line: 9, endLine: 12,
    iterationCount: partial.iterations?.length ?? 0, iterations: [],
    ...partial,
  };
}
function cap(v: Partial<CapturedValue> & { variableName: string }): CapturedValue {
  return { scopeName: 'OnRun', statementId: 0, value: v.value ?? 0, ...v };
}

suite('upstreamExecuteNormalizer', () => {
  suite('toDisplayValue', () => {
    test('primitives, null, and objects', () => {
      assert.strictEqual(toDisplayValue({ value: 'hi' } as any), 'hi');
      assert.strictEqual(toDisplayValue({ value: 6 } as any), '6');
      assert.strictEqual(toDisplayValue({ value: true } as any), 'true');
      assert.strictEqual(toDisplayValue({ value: null } as any), '');
      assert.strictEqual(toDisplayValue({ value: undefined } as any), '');
    });
    test('a capture error is distinct from a genuine null', () => {
      const err = toDisplayValue({ value: null, captureError: 'field read threw X' });
      assert.notStrictEqual(err, '');
      assert.ok(err.includes('capture error'));
    });
  });

  suite('adaptUpstreamLoop', () => {
    test('filters the flat series by (loop, iteration), preserving order and duplicates', () => {
      const caps: CapturedValue[] = [
        cap({ variableName: 'i', value: 1, loop: 0, iteration: 1 }),
        cap({ variableName: 'total', value: 1, loop: 0, iteration: 1 }),
        cap({ variableName: 'i', value: 2, loop: 0, iteration: 2 }),
        cap({ variableName: 'x', value: 9, loop: 1, iteration: 1 }), // a different loop
        cap({ variableName: 'i', value: 99 }),                        // untagged (outside loops)
      ];
      const l = loop({ id: 0, iterations: [{ index: 1, statements: [2], lines: [10] }, { index: 2, statements: [2], lines: [10] }] });
      const data = adaptUpstreamLoop(l, caps, []);
      assert.strictEqual(data.loopId, '0');
      assert.deepStrictEqual(data.steps[0].capturedValues.map((c) => [c.variableName, c.value]), [['i', '1'], ['total', '1']]);
      assert.deepStrictEqual(data.steps[1].capturedValues.map((c) => [c.variableName, c.value]), [['i', '2']]);
      // the other loop's and the untagged record never leak in
      assert.ok(!data.steps.some((s) => s.capturedValues.some((c) => c.value === '9' || c.value === '99')));
    });

    test('a field assignment is a column of its own: the field and the value it got', () => {
      const caps = [
        cap({ variableName: 'L', value: 'H1, 1', field: { id: 3, name: 'Amount' }, fieldValue: 10.0, loop: 0, iteration: 1 }),
        cap({ variableName: 'L', value: 'H1, 1', loop: 0, iteration: 1 }),
      ];
      const l = loop({ id: 0, iterations: [{ index: 1, statements: [1], lines: [7] }] });
      assert.deepStrictEqual(adaptUpstreamLoop(l, caps, []).steps[0].capturedValues.map((c) => [c.variableName, c.value]),
        [['L.Amount', '10'], ['L', 'H1, 1']]);
    });

    test('keeps scopeName and statementId so a callee local is distinguishable', () => {
      const caps = [
        cap({ variableName: 'total', value: 3, scopeName: 'OnRun', statementId: 1, loop: 0, iteration: 1 }),
        cap({ variableName: 'total', value: 5, scopeName: 'Calc', statementId: 2, loop: 0, iteration: 1 }),
      ];
      const l = loop({ id: 0, iterations: [{ index: 1, statements: [1], lines: [7] }] });
      const step = adaptUpstreamLoop(l, caps, []).steps[0];
      assert.strictEqual(step.capturedValues.length, 2); // duplicates preserved in the adapter
      assert.deepStrictEqual(step.capturedValues.map((c) => c.scopeName), ['OnRun', 'Calc']);
    });

    test('messages are filtered and projected to text', () => {
      const msgs: UpstreamMessage[] = [
        { text: 'LOOP_1', loop: 0, iteration: 1 },
        { text: 'LOOP_2', loop: 0, iteration: 2 },
        { text: 'AFTER' }, // outside the loop
      ];
      const l = loop({ id: 0, iterations: [{ index: 1, statements: [], lines: [] }, { index: 2, statements: [], lines: [] }] });
      const data = adaptUpstreamLoop(l, [], msgs);
      assert.deepStrictEqual(data.steps[0].messages, ['LOOP_1']);
      assert.deepStrictEqual(data.steps[1].messages, ['LOOP_2']);
    });

    test('messageRecords keep the statement of each message, per iteration', () => {
      const msgs: UpstreamMessage[] = [
        { text: 'LOOP_1', scopeName: 'OnRun', statementId: 4, loop: 0, iteration: 1 },
        { text: 'CALLEE', scopeName: 'Calc', statementId: 9, loop: 0, iteration: 1 },
        { text: 'LOOP_2', scopeName: 'OnRun', statementId: 4, loop: 0, iteration: 2 },
        { text: 'BARE', loop: 0, iteration: 2 },
        { text: 'OTHER', scopeName: 'OnRun', statementId: 6, loop: 1, iteration: 1 },
        { text: 'AFTER', scopeName: 'OnRun', statementId: 7 },
      ];
      const l = loop({ id: 0, iterations: [{ index: 1, statements: [], lines: [] }, { index: 2, statements: [], lines: [] }] });
      const data = adaptUpstreamLoop(l, [], msgs);
      assert.deepStrictEqual(data.steps[0].messageRecords, [
        { text: 'LOOP_1', scopeName: 'OnRun', statementId: 4 },
        { text: 'CALLEE', scopeName: 'Calc', statementId: 9 },
      ]);
      assert.deepStrictEqual(data.steps[1].messageRecords, [
        { text: 'LOOP_2', scopeName: 'OnRun', statementId: 4 },
        { text: 'BARE', scopeName: undefined, statementId: undefined },
      ]);
      assert.deepStrictEqual(data.steps[1].messages, ['LOOP_2', 'BARE'], 'the texts stay beside them');
    });

    test('root loop, parent, unsegmentable, closedBy', () => {
      const root = adaptUpstreamLoop(loop({ id: 0, iterationCount: 2, iterations: [{ index: 1, statements: [], lines: [] }, { index: 2, statements: [], lines: [] }], closedBy: 'exit' }), [], []);
      assert.strictEqual(root.parentLoopId, null);
      assert.strictEqual(root.parentIteration, null);
      assert.strictEqual(root.closedBy, 'exit');

      const child = adaptUpstreamLoop(loop({ id: 2, parentLoop: 0, parentIteration: 2, iterations: [{ index: 1, statements: [], lines: [] }] }), [], []);
      assert.strictEqual(child.parentLoopId, '0');
      assert.strictEqual(child.parentIteration, 2);

      const unseg = adaptUpstreamLoop(loop({ id: 3, unsegmentable: 'emptyBody', iterations: [] }), [], []);
      assert.strictEqual(unseg.iterationCount, 0);
      assert.strictEqual(unseg.unsegmentable, 'emptyBody');
      assert.strictEqual(unseg.steps.length, 0);
    });
  });

  suite('detection', () => {
    test('upstream: tests[].loops present', () => {
      const r = normalizeExecuteResponse({
        tests: [{ name: 'X.OnRun', loops: [loop({ id: 0, iterations: [{ index: 1, statements: [2], lines: [10] }] })], capturedValues: [cap({ variableName: 'i', value: 1, loop: 0, iteration: 1 })] }],
        messages: [{ text: 'M', scopeName: 'OnRun', statementId: 3, loop: 0, iteration: 1 }],
      });
      assert.strictEqual(r.shape, 'upstream');
      assert.strictEqual(r.iterations.length, 1);
      assert.deepStrictEqual(r.iterations[0].steps[0].messageRecords, [{ text: 'M', scopeName: 'OnRun', statementId: 3 }]);
      assert.strictEqual(r.capturedValues.length, 1);       // aggregate legacy projection rebuilt
      assert.deepStrictEqual(r.messages, ['M']);            // text projection
      assert.strictEqual(r.structuredMessages.length, 1);   // retained
    });

    test('a response with only top-level iterations yields no iterations: v3 never sends them', () => {
      const r = normalizeExecuteResponse({
        tests: [{ name: 'X.OnRun' }],
        iterations: [{ loopId: 'L0', sourceFile: 'src/X.al', loopLine: 1, loopEndLine: 1, parentLoopId: null, parentIteration: null, iterationCount: 1, steps: [] }],
        capturedValues: [{ scopeName: 'OnRun', variableName: 'i', value: 1, statementId: 0 }],
        messages: ['M'],
      });
      assert.strictEqual(r.shape, 'none');
      assert.deepStrictEqual(r.iterations, []);
      assert.deepStrictEqual(r.messages, ['M']);
    });

    test('none: tracking off (tests but no loops, no iterations) is not a warning shape', () => {
      const r = normalizeExecuteResponse({ tests: [{ name: 'X.OnRun', capturedValues: [] }] });
      assert.strictEqual(r.shape, 'none');
      assert.strictEqual(r.iterations.length, 0);
    });

    test('top-level iterations beside tests[].loops are ignored, not merged and not flagged', () => {
      const r = normalizeExecuteResponse({
        tests: [{ name: 'X.OnRun', loops: [loop({ id: 0, iterations: [{ index: 1, statements: [], lines: [] }] })], capturedValues: [] }],
        iterations: [{ loopId: 'L0', sourceFile: 'src/X.al', loopLine: 1, loopEndLine: 1, parentLoopId: null, parentIteration: null, iterationCount: 5, steps: [] }],
      });
      assert.strictEqual(r.shape, 'upstream');
      assert.ok(!('conflict' in r));
      assert.deepStrictEqual(r.iterations.map(i => i.loopId), ['0']);
    });

    test('multi-bundle: loop ids unique per response, captures filtered per test', () => {
      const r = normalizeExecuteResponse({
        tests: [
          { name: 'A.OnRun', loops: [loop({ id: 0, scope: 'OnRun', iterations: [{ index: 1, statements: [], lines: [] }] })], capturedValues: [cap({ variableName: 'i', value: 1, loop: 0, iteration: 1 })] },
          { name: 'B.OnRun', loops: [loop({ id: 1, scope: 'OnRun', iterations: [{ index: 1, statements: [], lines: [] }] })], capturedValues: [cap({ variableName: 'j', value: 7, loop: 1, iteration: 1 })] },
        ],
        messages: [{ text: 'A1', loop: 0, iteration: 1 }, { text: 'B1', loop: 1, iteration: 1 }],
      });
      assert.strictEqual(r.shape, 'upstream');
      assert.deepStrictEqual(r.iterations.map((i) => i.loopId), ['0', '1']);
      // A's capture only in loop 0's step, B's only in loop 1's — no cross-bundle mixing
      assert.deepStrictEqual(r.iterations[0].steps[0].capturedValues.map((c) => c.variableName), ['i']);
      assert.deepStrictEqual(r.iterations[1].steps[0].capturedValues.map((c) => c.variableName), ['j']);
      assert.strictEqual(r.iterations[0].steps[0].messages[0], 'A1');
      assert.strictEqual(r.iterations[1].steps[0].messages[0], 'B1');
    });

    test('a field assignment of a scratch run shows the field value, not the record key', () => {
      const r = normalizeExecuteResponse({
        tests: [{ name: 'X.OnRun', loops: [], capturedValues: [
          cap({ variableName: 'L', value: 'H1', field: { id: 1, name: 'K' }, fieldValue: 'H1' }),
          cap({ variableName: 'L', value: 'H1', field: { id: 3, name: 'Amount' }, fieldValue: 20 }),
          cap({ variableName: 'L', value: 'H1', field: { id: 4, name: 'My Name' }, fieldValue: 'x' }),
          cap({ variableName: 'L', value: 'H1', field: { id: 5, name: 'Pic' }, fieldCaptureError: 'unreadable' }),
          cap({ variableName: 'n', value: null, captureError: 'boom' }),
        ] }],
      });
      assert.deepStrictEqual(r.capturedValues.map((c) => [c.variableName, c.value]), [
        ['L.K', 'H1'], ['L.Amount', '20'], ['L."My Name"', 'x'], ['L', 'H1'], ['n', '<capture error: boom>'],
      ]);
    });

    test('each capture and message is read a fixed number of times, however many iterations', () => {
      let reads = 0;
      const counted = <T extends object>(o: T): T => {
        const loopId = (o as any).loop;
        return Object.defineProperty(o, 'loop', { get: () => { reads++; return loopId; }, enumerable: true });
      };
      const n = 300;
      const iterations = Array.from({ length: n }, (_, i) => ({ index: i + 1, statements: [1], lines: [5] }));
      const caps = iterations.map((it) => counted(cap({ variableName: 'i', value: it.index, loop: 0, iteration: it.index })));
      const msgs = iterations.map((it) => counted({ text: `M${it.index}`, loop: 0, iteration: it.index }));
      const r = normalizeExecuteResponse({ tests: [{ name: 'X.OnRun', loops: [loop({ id: 0, iterations })], capturedValues: caps }], messages: msgs });
      assert.deepStrictEqual(r.iterations[0].steps[n - 1].capturedValues.map((c) => c.value), [String(n)]);
      assert.deepStrictEqual(r.iterations[0].steps[n - 1].messages, [`M${n}`]);
      assert.ok(reads <= 4 * 2 * n, `${reads} reads of the loop tag for ${2 * n} records`);
    });

    test('unresolvedScopes surfaced from upstream tests', () => {
      const r = normalizeExecuteResponse({ tests: [{ name: 'X.OnRun', loops: [], capturedValues: [], unresolvedScopes: ['OnValidate@src/T.al'] }] });
      assert.deepStrictEqual(r.unresolvedScopes, ['OnValidate@src/T.al']);
    });
  });

  suite('recordEventsOf', () => {
    const table = { id: 71001, name: 'Chk Line' };
    const key = [{ id: 1, name: 'No.', value: 'H1' }];
    const write = { kind: 'write', operation: 'insert', ok: true, runTrigger: false, seq: 1, table, temporary: false, key, fields: [{ id: 3, name: 'Amount', after: 100 }] };
    const load = { kind: 'load', operation: 'load', found: true, seq: 2, table, temporary: false, key };
    const rollback = { kind: 'transactionEnd', operation: 'rollback', by: 'assertError', seq: 3, undone: [1] };

    test('the three kinds are kept as sent, in order', () => {
      assert.deepStrictEqual(recordEventsOf({ recordEvents: [write, load, rollback] }), { recordEvents: [write, load, rollback] });
    });

    test('every write operation and both transaction ends are known', () => {
      const events = [
        ...['insert', 'modify', 'delete', 'rename', 'modifyAll', 'deleteAll', 'truncate'].map(operation => ({ ...write, operation })),
        ...['commit', 'rollback'].map(operation => ({ ...rollback, operation })),
      ];
      assert.strictEqual(recordEventsOf({ recordEvents: events }).recordEvents!.length, 9);
    });

    test('an unknown kind, an unknown operation and a non-object are skipped', () => {
      const events = [
        { kind: 'lock', operation: 'lock', seq: 0 },
        write,
        { ...write, operation: 'upsert' },
        { ...load, operation: 'peek' },
        { ...rollback, operation: 'savepoint' },
        { kind: 'constructor', operation: 'load' },
        { operation: 'insert' },
        null,
        'write',
        load,
      ];
      assert.deepStrictEqual(recordEventsOf({ recordEvents: events }).recordEvents, [write, load]);
    });

    test('the truncation flags are kept, each on its own', () => {
      for (const flag of ['recordEventsTruncated', 'recordLoadsTruncated', 'transactionEndsTruncated']) {
        assert.deepStrictEqual(recordEventsOf({ recordEvents: [], [flag]: true }), { recordEvents: [], [flag]: true });
      }
      assert.deepStrictEqual(recordEventsOf({ recordEvents: [], recordEventsTruncated: false }), { recordEvents: [] });
    });

    test('a test without the array has nothing: the run did not ask or the runner cannot', () => {
      for (const t of [{}, { recordEvents: null }, { recordEvents: 'x', recordEventsTruncated: true }, null, undefined]) {
        assert.deepStrictEqual(recordEventsOf(t), {});
      }
    });
  });
});
