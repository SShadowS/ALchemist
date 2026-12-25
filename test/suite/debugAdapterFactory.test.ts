import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import {
  AlchemistDebugAdapterFactory,
  resolveSourcePaths,
  ALCHEMIST_DEBUG_TYPE,
} from '../../src/debug/debugAdapterFactory';

const FIX = path.resolve(__dirname, '../../../test/fixtures');

suite('AlchemistDebugAdapterFactory', () => {
  const RUNNER = path.join('C:', 'tools', 'al-runner.exe');
  const WS = path.resolve('/ws');

  function factoryWith(runnerPath: string | Error) {
    return new AlchemistDebugAdapterFactory({
      locate: async () => {
        if (runnerPath instanceof Error) throw runnerPath;
        return runnerPath;
      },
    });
  }

  test('spawns `al-runner debug --stdio APP`', async () => {
    const factory = factoryWith(RUNNER);
    const session: any = { configuration: { bundleDir: path.join(WS, 'app') }, workspaceFolder: undefined };

    const descriptor: any = await factory.createDebugAdapterDescriptor(session);

    assert.strictEqual(descriptor.command, RUNNER);
    assert.deepStrictEqual(descriptor.args, ['debug', '--stdio', path.join(WS, 'app')]);
  });

  test('a testFilter becomes --test-exact, before the apps', async () => {
    const factory = factoryWith(RUNNER);
    const session: any = { configuration: { bundleDir: WS, testFilter: 'Codeunit50100.Space Step' }, workspaceFolder: undefined };
    const descriptor: any = await factory.createDebugAdapterDescriptor(session);
    assert.deepStrictEqual(descriptor.args, ['debug', '--stdio', '--test-exact', 'Codeunit50100.Space Step', WS]);
  });

  test('a list of tests becomes one --test-exact each', async () => {
    const factory = factoryWith(RUNNER);
    const session: any = { configuration: { bundleDir: WS, testFilter: ['Codeunit50100.A', 'Codeunit50100.B'] }, workspaceFolder: undefined };
    const descriptor: any = await factory.createDebugAdapterDescriptor(session);
    assert.deepStrictEqual(descriptor.args, ['debug', '--stdio', '--test-exact', 'Codeunit50100.A', '--test-exact', 'Codeunit50100.B', WS]);
  });

  test('an empty testFilter adds no option', async () => {
    const factory = factoryWith(RUNNER);
    const session: any = { configuration: { bundleDir: WS, testFilter: '' }, workspaceFolder: undefined };
    const descriptor: any = await factory.createDebugAdapterDescriptor(session);
    assert.deepStrictEqual(descriptor.args, ['debug', '--stdio', WS]);
  });

  test('an explicit sourcePaths list is passed through in full — a bundle directory is one app, not the whole picture', async () => {
    const factory = factoryWith(RUNNER);
    const mainApp = path.join(WS, 'MainApp');
    const dep = path.join(WS, 'Dep');
    const session: any = {
      configuration: { sourcePaths: [mainApp, dep] },
      workspaceFolder: undefined,
    };

    const descriptor: any = await factory.createDebugAdapterDescriptor(session);

    assert.deepStrictEqual(descriptor.args, ['debug', '--stdio', mainApp, dep]);
  });

  test('runner resolution failure surfaces an actionable error', async () => {
    const factory = factoryWith(new Error('al-runner is not on the PATH'));
    const session: any = { configuration: { bundleDir: WS }, workspaceFolder: undefined };

    await assert.rejects(
      () => factory.createDebugAdapterDescriptor(session),
      (err: Error) => {
        assert.strictEqual(err.message, 'ALchemist debug: AL Runner is required to debug AL tests: al-runner is not on the PATH');
        return true;
      },
    );
  });

  test('debug type is the one the package.json contribution declares', () => {
    assert.strictEqual(ALCHEMIST_DEBUG_TYPE, 'alchemist');
  });
});

suite('resolveSourcePaths', () => {
  const WS = path.resolve('/ws');

  test('explicit sourcePaths wins over bundleDir entirely', () => {
    const mainApp = path.join(WS, 'MainApp');
    const dep = path.join(WS, 'Dep');
    assert.deepStrictEqual(
      resolveSourcePaths({ bundleDir: path.join(WS, 'ignored'), sourcePaths: [mainApp, dep] }, WS),
      [mainApp, dep],
    );
  });

  test('relative entries in an explicit sourcePaths list resolve against the workspace folder', () => {
    assert.deepStrictEqual(
      resolveSourcePaths({ sourcePaths: ['MainApp', 'Dep'] }, WS),
      [path.join(WS, 'MainApp'), path.join(WS, 'Dep')],
    );
  });

  test('an empty sourcePaths array falls back to bundleDir, not an empty --dap invocation', () => {
    assert.deepStrictEqual(
      resolveSourcePaths({ bundleDir: path.join(WS, 'out'), sourcePaths: [] }, WS),
      [path.join(WS, 'out')],
    );
  });

  test('explicit bundleDir wins when no sourcePaths given', () => {
    assert.deepStrictEqual(resolveSourcePaths({ bundleDir: path.join(WS, 'out') }, WS), [path.join(WS, 'out')]);
  });

  test('a relative bundleDir resolves against the workspace folder', () => {
    assert.deepStrictEqual(resolveSourcePaths({ bundleDir: 'app' }, WS), [path.join(WS, 'app')]);
  });

  test('a config with only the removed `program` falls back to the workspace folder', () => {
    const config = { program: path.join(WS, 'app', 'Foo.al') } as Parameters<typeof resolveSourcePaths>[0];
    assert.deepStrictEqual(resolveSourcePaths(config, WS), [WS]);
    assert.throws(() => resolveSourcePaths(config, undefined), /bundleDir/);
  });

  test('falls back to the workspace folder when nothing else is given', () => {
    assert.deepStrictEqual(resolveSourcePaths({}, WS), [WS]);
  });

  test('throws when nothing can be resolved', () => {
    assert.throws(() => resolveSourcePaths({}, undefined), /bundleDir/);
  });

  // AL.Runner 2.7.0 requires every sourcePaths entry to be an *existing
  // directory* — a `.al` file path is rejected with "bundle directory not
  // found" (the bug that shipped in scratch mode). The runner also accepts
  // relative paths, but resolves them against its own cwd rather than the
  // workspace, so a relative entry would silently point at the wrong place.
  // These tests pin both requirements against real on-disk fixtures.
  suite('resolveSourcePaths — directory + absoluteness contract', () => {
    test('an explicit absolute sourcePaths list resolves to existing directories', () => {
      const mainApp = path.join(FIX, 'multi-app', 'MainApp');
      const testApp = path.join(FIX, 'multi-app', 'MainApp.Test');
      const resolved = resolveSourcePaths({ sourcePaths: [mainApp, testApp] }, FIX);

      for (const p of resolved) {
        assert.ok(path.isAbsolute(p), `expected an absolute path, got ${p}`);
        assert.ok(fs.statSync(p).isDirectory(), `expected an existing directory, got ${p}`);
      }
    });

    test('a relative sourcePaths entry resolves against the workspace folder to a real existing directory', () => {
      // The runner itself would accept 'multi-app/MainApp' as-is and
      // resolve it against ITS OWN cwd — silently wrong for us. This
      // proves ALchemist resolves it against the workspace folder instead,
      // landing on the real fixture directory rather than a path relative
      // to wherever the test process happens to run from.
      const resolved = resolveSourcePaths({ sourcePaths: ['multi-app/MainApp', 'multi-app/MainApp.Test'] }, FIX);

      for (const p of resolved) {
        assert.ok(path.isAbsolute(p), `expected an absolute path, got ${p}`);
        assert.ok(fs.statSync(p).isDirectory(), `expected an existing directory, got ${p}`);
      }
      assert.deepStrictEqual(
        resolved.sort(),
        [path.join(FIX, 'multi-app', 'MainApp'), path.join(FIX, 'multi-app', 'MainApp.Test')].sort(),
      );
    });

    test('a relative bundleDir fallback also resolves to a real existing directory', () => {
      const resolved = resolveSourcePaths({ bundleDir: path.join('multi-app', 'MainApp') }, FIX);
      assert.strictEqual(resolved.length, 1);
      assert.ok(path.isAbsolute(resolved[0]));
      assert.ok(fs.statSync(resolved[0]).isDirectory());
    });
  });
});
