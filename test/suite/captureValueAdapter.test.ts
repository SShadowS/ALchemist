import * as assert from 'assert';
import { v2ToV1Captured } from '../../src/execution/captureValueAdapter';
import { CapturedValue } from '../../src/execution/protocolV2Types';

function captured(overrides: Partial<CapturedValue> = {}): CapturedValue {
  return {
    scopeName: 'Codeunit 50100.Run',
    objectName: 'My Codeunit',
    variableName: 'Total',
    value: '42',
    statementId: 17,
    ...overrides,
  };
}

suite('captureValueAdapter', () => {
  test('preserves common captured-value fields', () => {
    const result = v2ToV1Captured(captured({
      alSourceFile: 'src/MyCodeunit.Codeunit.al',
    }));

    assert.deepStrictEqual(result, {
      scopeName: 'Codeunit 50100.Run',
      sourceFile: 'src/MyCodeunit.Codeunit.al',
      variableName: 'Total',
      value: '42',
      statementId: 17,
    });
  });

  test('prefers capture alSourceFile over object name', () => {
    const result = v2ToV1Captured(captured({
      alSourceFile: 'src/Owned.Codeunit.al',
      objectName: 'Different Object',
    }));

    assert.strictEqual(result.sourceFile, 'src/Owned.Codeunit.al');
  });

  test('falls back to objectName when the capture has no source file', () => {
    const result = v2ToV1Captured(captured({
      alSourceFile: undefined,
      objectName: 'My Codeunit',
    }));

    assert.strictEqual(result.sourceFile, 'My Codeunit');
  });

  test('uses an empty source file when every source hint is absent', () => {
    const result = v2ToV1Captured(captured({
      alSourceFile: undefined,
      objectName: undefined,
    }));

    assert.strictEqual(result.sourceFile, '');
  });

  test('leaves string values unchanged', () => {
    const result = v2ToV1Captured(captured({
      value: '{"already":"text"}',
    }));

    assert.strictEqual(result.value, '{"already":"text"}');
  });

  test('JSON-serializes non-string protocol values', () => {
    const cases: Array<[unknown, string]> = [
      [42, '42'],
      [true, 'true'],
      [null, 'null'],
      [[1, 'two'], '[1,"two"]'],
      [{ amount: 12, active: false }, '{"amount":12,"active":false}'],
    ];

    for (const [value, expected] of cases) {
      const result = v2ToV1Captured(captured({ value }));
      assert.strictEqual(result.value, expected);
    }
  });

  test('a value the runner could not render shows its capture error, never null', () => {
    const result = v2ToV1Captured(captured({ variableName: 'MyList', value: null, captureError: 'a List is not rendered yet' }));
    assert.strictEqual(result.value, '<capture error: a List is not rendered yet>');
  });

  test('does not mutate the v2 capture', () => {
    const input = captured({
      alSourceFile: 'src/Input.al',
      value: { nested: ['value'] },
    });
    const snapshot = JSON.stringify(input);

    v2ToV1Captured(input);

    assert.strictEqual(JSON.stringify(input), snapshot);
  });

  suite('a field assignment (runners with capturedAssignedField)', () => {
    const assigned = (name: string, fieldValue: unknown, more: Partial<CapturedValue> = {}) =>
      v2ToV1Captured(captured({ variableName: 'L', value: 'H1, 2', field: { id: 3, name }, fieldValue, ...more }));

    test('is shown as the field and the value it got, not as the record and its key', () => {
      const r = assigned('Amount', 20.0);
      assert.deepStrictEqual([r.variableName, r.value], ['L.Amount', '20']);
      assert.deepStrictEqual([assigned('Category', 'EVEN').value, assigned('Blocked', true).value], ['EVEN', 'true']);
    });

    test('a field name that is no plain identifier is quoted, as AL writes it', () => {
      assert.strictEqual(assigned('Line No.', 2).variableName, 'L."Line No."');
      assert.strictEqual(assigned('No_2', 2).variableName, 'L.No_2');
      assert.strictEqual(assigned('2nd', 2).variableName, 'L."2nd"');
    });

    test('a field the runner could not read (Blob, Media) stays the record and its key', () => {
      const r = assigned('Picture', null, { fieldCaptureError: 'Blob' });
      assert.deepStrictEqual([r.variableName, r.value], ['L', 'H1, 2']);
    });

    test('a field of a shape it does not know stays the record and its key', () => {
      for (const field of [null, 'Amount', { id: 3 }, { name: 7 }]) {
        const r = v2ToV1Captured(captured({ variableName: 'L', value: 'H1, 2', field: field as never, fieldValue: 20 }));
        assert.deepStrictEqual([r.variableName, r.value], ['L', 'H1, 2']);
      }
    });
  });
});
