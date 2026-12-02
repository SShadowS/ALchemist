import { WorkspaceModel } from '../workspace/workspaceModel';

export type SaveScope = 'current' | 'all' | 'off';

export interface SaveRunPlan {
  appId: string;
  appName: string;
  appPath: string;
}

/**
 * Decide which test runs should fire on file save. Fallback-tier semantics:
 *   - 'current': run tests in the saved file's owning app plus every app
 *     that transitively depends on it.
 *   - 'all': run tests in every app in the workspace.
 *   - 'off': return no runs.
 *
 * Returns [] when scope='current' and the file is outside every AL app.
 */
export function planSaveRuns(
  savedFilePath: string,
  model: WorkspaceModel,
  scope: SaveScope,
): SaveRunPlan[] {
  if (scope === 'off') return [];

  if (scope === 'all') {
    return model.getApps().map(a => ({ appId: a.id, appName: a.name, appPath: a.path }));
  }

  // scope === 'current'
  const owning = model.getAppContaining(savedFilePath);
  if (!owning) return [];
  return model.getDependents(owning.id).map(a => ({ appId: a.id, appName: a.name, appPath: a.path }));
}

export type RunPlan =
  | { kind: 'scratch' }
  | { kind: 'saveFirst' }
  | { kind: 'tests'; appIds: string[]; affectedOnly: boolean }
  | { kind: 'notInApp' };

/**
 * What a save or Run Now does with a file. `scope` is the run-on-save setting: unless it is 'off', a
 * dirty file is only saved, because the save runs it. A save passes `isDirty` false.
 */
export function planRun(
  filePath: string,
  isScratch: boolean,
  isDirty: boolean,
  scope: SaveScope,
  model: WorkspaceModel,
): RunPlan {
  if (!isScratch && !model.getAppContaining(filePath)) { return { kind: 'notInApp' }; }
  if (isDirty && scope !== 'off') { return { kind: 'saveFirst' }; }
  if (isScratch) { return { kind: 'scratch' }; }
  const all = scope === 'all';
  return {
    kind: 'tests',
    appIds: planSaveRuns(filePath, model, all ? 'all' : 'current').map(p => p.appId),
    affectedOnly: !all,
  };
}
