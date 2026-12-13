import * as assert from 'assert';
import * as path from 'path';
import { discoverTestsFromContent, codeunitsFromList, ListedTest } from '../../src/testing/testDiscovery';

suite('TestDiscovery', () => {
  test('discovers test procedures in a test codeunit', () => {
    const content = `
codeunit 50200 "Test Sales Calculation"
{
    Subtype = Test;

    [Test]
    procedure TestBasicDiscount()
    begin
        // test code
    end;

    [Test]
    procedure TestVolumeDiscount()
    begin
        // test code
    end;

    procedure HelperProc()
    begin
        // not a test
    end;
}`;
    const result = discoverTestsFromContent(content, 'TestSales.al');
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].codeunitName, 'Test Sales Calculation');
    assert.strictEqual(result[0].codeunitId, 50200);
    assert.strictEqual(result[0].tests.length, 2);
    assert.strictEqual(result[0].tests[0].name, 'TestBasicDiscount');
    assert.strictEqual(result[0].tests[1].name, 'TestVolumeDiscount');
  });

  test('ignores non-test codeunits', () => {
    const content = `
codeunit 50100 "Sales Calculation"
{
    procedure CalcDiscount()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'Sales.al');
    assert.strictEqual(result.length, 0);
  });

  test('discovers tests by [Test] attribute even without Subtype', () => {
    const content = `
codeunit 50201 "More Tests"
{
    [Test]
    procedure TestSomething()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'MoreTests.al');
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].tests.length, 1);
  });

  test('returns line numbers for test procedures', () => {
    const content = `codeunit 50200 "Test X"
{
    [Test]
    procedure TestA()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'TestX.al');
    assert.strictEqual(result[0].tests[0].line, 2); // 0-indexed line of [Test]
    assert.strictEqual(result[0].tests[0].procedureLine, 3);
  });

  test('procedureLine is the procedure line, also with attributes between [Test] and the procedure', () => {
    const content = `codeunit 50200 "Test X"
{
    [Test]
    [HandlerFunctions('MessageHandler')]
    [TransactionModel(TransactionModel::AutoRollback)]
    procedure TestA()
    begin
    end;

    [Test]
    local procedure TestB()
    begin
    end;
}`;
    const tests = discoverTestsFromContent(content, 'TestX.al')[0].tests;
    assert.deepStrictEqual(tests, [
      { name: 'TestA', line: 2, procedureLine: 5 },
      { name: 'TestB', line: 9, procedureLine: 10 },
    ]);
  });

  test('discovers multiple codeunits in same file', () => {
    const content = `
codeunit 50200 "Test A"
{
    [Test]
    procedure TestOne()
    begin
    end;
}

codeunit 50201 "Test B"
{
    [Test]
    procedure TestTwo()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'Multi.al');
    assert.strictEqual(result.length, 2);
    assert.strictEqual(result[0].codeunitName, 'Test A');
    assert.strictEqual(result[1].codeunitName, 'Test B');
  });

  test('handles [Test] with blank lines before procedure', () => {
    const content = `
codeunit 50200 "Test X"
{
    [Test]

    procedure TestWithGap()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'Gap.al');
    assert.strictEqual(result[0].tests.length, 1);
    assert.strictEqual(result[0].tests[0].name, 'TestWithGap');
  });

  test('handles local procedure with [Test]', () => {
    const content = `
codeunit 50200 "Test X"
{
    [Test]
    local procedure TestLocal()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'Local.al');
    assert.strictEqual(result[0].tests.length, 1);
    assert.strictEqual(result[0].tests[0].name, 'TestLocal');
  });

  test('finds the procedure after any number of comments, attributes and blank lines', () => {
    const content = `
codeunit 50200 "Test X"
{
    [Test]
    // comment
    // comment

    [HandlerFunctions('H')] // why
    [TransactionModel(TransactionModel::AutoRollback)]
    // comment
    procedure FarBelow()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'Far.al');
    assert.deepStrictEqual(result[0].tests, [{ name: 'FarBelow', line: 3, procedureLine: 10 }]);
  });

  test('a [Test] followed by other code is not attached to a later procedure', () => {
    const content = `
codeunit 50200 "Test X"
{
    [Test]
    var
        x: Integer;

    procedure NotATest()
    begin
    end;
}`;
    assert.strictEqual(discoverTestsFromContent(content, 'Stray.al').length, 0);
  });

  test('handles empty file', () => {
    const result = discoverTestsFromContent('', 'Empty.al');
    assert.strictEqual(result.length, 0);
  });
});

suite('TestDiscovery — unquoted names, namespaces, multiline attrs', () => {
  test('discovers tests in codeunit with unquoted name', () => {
    const content = `
codeunit 71180500 AlertEngineTestSESTM
{
    Subtype = Test;

    [Test]
    procedure NewInsertsAlertWithDefaultSeverity()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'AlertEngineTest.al');
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].codeunitId, 71180500);
    assert.strictEqual(result[0].codeunitName, 'AlertEngineTestSESTM');
    assert.strictEqual(result[0].tests.length, 1);
    assert.strictEqual(result[0].tests[0].name, 'NewInsertsAlertWithDefaultSeverity');
  });

  test('discovers tests in namespaced file with unquoted codeunit', () => {
    const content = `namespace STM.BusinessCentral.Sentinel.Test;

using STM.BusinessCentral.Sentinel;

codeunit 71180500 AlertEngineTestSESTM
{
    Subtype = Test;
    Access = Internal;

    [Test]
    procedure NewInsertsAlertWithDefaultSeverity()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'AlertEngineTest.al');
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].codeunitId, 71180500);
    assert.strictEqual(result[0].codeunitName, 'AlertEngineTestSESTM');
    assert.strictEqual(result[0].tests.length, 1);
    assert.strictEqual(result[0].tests[0].name, 'NewInsertsAlertWithDefaultSeverity');
  });

  test('still discovers tests in codeunit with quoted name (regression)', () => {
    const content = `
codeunit 50200 "Test Sales Calculation"
{
    Subtype = Test;

    [Test]
    procedure TestBasicDiscount()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'TestSales.al');
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].codeunitName, 'Test Sales Calculation');
  });

  test('handles mixed codeunits (one quoted, one unquoted) in same file', () => {
    const content = `
codeunit 50100 "Old Style Test"
{
    [Test]
    procedure A() begin end;
}

codeunit 50101 NewStyleTest
{
    [Test]
    procedure B() begin end;
}`;
    const result = discoverTestsFromContent(content, 'Mixed.al');
    assert.strictEqual(result.length, 2);
    assert.strictEqual(result[0].codeunitName, 'Old Style Test');
    assert.strictEqual(result[1].codeunitName, 'NewStyleTest');
  });

  test('rejects malformed codeunit header (missing id)', () => {
    const content = `
codeunit SomeCodeunit
{
    [Test]
    procedure X() begin end;
}`;
    const result = discoverTestsFromContent(content, 'Bad.al');
    assert.strictEqual(result.length, 0);
  });

  test('does not exclude AL keywords from bare-identifier slot (documents current behavior)', () => {
    // The regex is intentionally permissive — AL.Runner is the authority on
    // whether the source compiles. Verify our extractor returns whatever the
    // file says, even when the name is a reserved word.
    const content = `
codeunit 50100 procedure
{
    [Test]
    procedure X() begin end;
}`;
    const result = discoverTestsFromContent(content, 'Weird.al');
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].codeunitName, 'procedure');
  });

  test('discovers test with multi-attribute decoration on same line', () => {
    const content = `
codeunit 50200 MultiAttrTest
{
    Subtype = Test;

    [Test]
    [HandlerFunctions('MessageHandler')]
    procedure WithHandler()
    begin
    end;

    [MessageHandler]
    procedure MessageHandler(Msg: Text[1024])
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'MultiAttr.al');
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].tests.length, 1, 'one [Test] procedure (the [MessageHandler]-decorated one is not a test)');
    assert.strictEqual(result[0].tests[0].name, 'WithHandler');
  });

  test('discovers test with combined attributes [Test, HandlerFunctions(...)] on one line', () => {
    const content = `
codeunit 50201 CombinedAttrTest
{
    Subtype = Test;

    [Test, HandlerFunctions('H')]
    procedure CombinedAttr()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'CombinedAttr.al');
    // Behavior: TEST_ATTR_REGEX is /^\s*\[Test\]\s*$/i — strict equality, requiring
    // [Test] alone on the line. Combined-attribute syntax [Test, HandlerFunctions(...)]
    // does NOT match. This is a known limit of the regex discovery.
    assert.strictEqual(result.length, 0, 'documented gap: comma-separated [Test, HandlerFunctions(...)] not detected; stacked [Test] then [HandlerFunctions(...)] on next line works (Plan B fixes via tree-sitter)');
  });

  test('discovers test in codeunit with underscore-prefixed bare name', () => {
    // Valid AL: identifiers may start with underscore. Edge case the regex
    // accepts ([A-Za-z_]\w*); document via a test.
    const content = `
codeunit 50300 _LegacyName
{
    Subtype = Test;

    [Test]
    procedure RunsCleanly()
    begin
    end;
}`;
    const result = discoverTestsFromContent(content, 'Legacy.al');
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].codeunitName, '_LegacyName');
    assert.strictEqual(result[0].tests.length, 1);
    assert.strictEqual(result[0].tests[0].name, 'RunsCleanly');
  });
});

suite('TestDiscovery: the runner list (AL Runner #10245)', () => {
  const app = path.resolve('pr', 'a');
  const fwd = (...parts: string[]) => path.join(app, ...parts).replace(/\\/g, '/');
  const t = (codeunit: number, codeunitName: string, file: string, line: number, method: string): ListedTest =>
    ({ codeunit, codeunitName, column: 15, file, line, method, name: `Codeunit${codeunit}.${method}` });
  const list = [
    t(50001, 'A Tests', fwd('src', 'Tests.al'), 6, 'Passes'),
    t(50001, 'A Tests', fwd('src', 'Tests.al'), 11, 'Quoted Name'),
    t(50002, 'B Tests', fwd('src', 'Tests.al'), 20, 'Second'),
    t(50003, 'C Tests', fwd('Other.al'), 4, 'Third'),
    t(50001, 'A Tests', fwd('src', 'Tests.al'), 30, 'Later'),
  ];

  test('groups by file and codeunit in the order given', () => {
    const cus = codeunitsFromList(app, list);
    assert.deepStrictEqual(cus.map(c => [c.codeunitId, c.codeunitName]), [[50001, 'A Tests'], [50002, 'B Tests'], [50003, 'C Tests']]);
    assert.deepStrictEqual(cus[0].tests.map(x => x.name), ['Passes', 'Quoted Name', 'Later']);
  });

  test('fileName is relative to the app folder, with native separators', () => {
    const cus = codeunitsFromList(app, list);
    assert.deepStrictEqual(cus.map(c => c.fileName), [path.join('src', 'Tests.al'), path.join('src', 'Tests.al'), 'Other.al']);
  });

  test('line 6 becomes line and procedureLine 5, and a quoted name stays as the runner gives it', () => {
    const [a] = codeunitsFromList(app, list);
    assert.deepStrictEqual(a.tests[0], { name: 'Passes', line: 5, procedureLine: 5 });
    assert.deepStrictEqual(a.tests[1], { name: 'Quoted Name', line: 10, procedureLine: 10 });
  });

  test('an empty list is no codeunit', () => {
    assert.deepStrictEqual(codeunitsFromList(app, []), []);
  });
});
