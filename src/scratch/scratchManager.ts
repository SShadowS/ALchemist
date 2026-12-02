import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { AlApp } from '../workspace/types';

/** The app a scratch file runs against. Undefined is standalone: no stored id, or its app left the workspace. */
export function scratchAppFor(apps: AlApp[], storedId: string | undefined): AlApp | undefined {
  return storedId ? apps.find(a => a.id === storedId) : undefined;
}

/** One entry of Open Scratch File, shaped as a quick pick item. */
export interface ScratchFileEntry {
  path: string;
  label: string;
  description: string;
  detail: string;
}

const SCRATCH_DIR_NAME = 'alchemist-scratch';
const APP_ID_KEY = 'alchemist.scratchApp.';
const NEW_SCRATCH_FILE = 'New Scratch File';

/** True when `filePath` lies inside `scratchDir`; the directory itself does not count. */
export function isScratchFile(filePath: string, scratchDir: string): boolean {
  const relative = path.relative(scratchDir, filePath);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

const SCRATCH_BUNDLE_NAME_REGEX = /^scratch(\d+)$/;

/**
 * The bundle directory to hand AL.Runner for a given scratch file.
 *
 * AL.Runner 2.7.0's `execute` command requires `sourcePaths` entries to be
 * bundle directories, not individual .al files — passing the scratch file
 * itself fails with "bundle directory not found". Each scratch file lives
 * in its own same-named subdirectory of alchemist-scratch/, so the bundle
 * directory is simply that file's parent directory.
 */
export function getScratchBundleDir(scratchFilePath: string): string {
  return path.dirname(scratchFilePath);
}

const SCRATCH_APP_ID = 'a1c4e315-5c7a-4c8b-9e0f-000000000001';

/**
 * Makes the scratch file's folder an app and returns the `sourcePaths` to run it with.
 * AL Runner v3 runs app folders only, and lets the scratch code call `app` only when the
 * scratch app declares it as a dependency (AL Runner #9987 would remove the need).
 */
export function prepareScratchApp(scratchFilePath: string, app?: AlApp): string[] {
  const bundleDir = getScratchBundleDir(scratchFilePath);
  fs.writeFileSync(path.join(bundleDir, 'app.json'), JSON.stringify({
    id: SCRATCH_APP_ID,
    name: 'ALchemist Scratch',
    publisher: 'ALchemist',
    version: '1.0.0.0',
    idRanges: [{ from: 50000, to: 99999 }],
    runtime: '12.0',
    dependencies: app ? [{ id: app.id, name: app.name, publisher: app.publisher, version: app.version }] : [],
  }, null, 2));
  return app ? [app.path, bundleDir] : [bundleDir];
}

export class ScratchManager {
  private readonly scratchDir: string;
  private scratchCounter = 0;

  /** `state` holds the app each scratch file runs against. Without it every file is standalone. */
  constructor(globalStoragePath: string, private readonly state?: Pick<vscode.Memento, 'get' | 'update'>) {
    this.scratchDir = path.join(globalStoragePath, SCRATCH_DIR_NAME);
    if (!fs.existsSync(this.scratchDir)) {
      fs.mkdirSync(this.scratchDir, { recursive: true });
    }
    // Older versions left scratch files loose directly in scratchDir; move
    // each into its own same-named subdirectory so AL.Runner 2.7.0's
    // bundle-directory requirement is met (see getScratchBundleDir above).
    this.migrateLooseScratchFiles();
    // Continue numbering from the highest existing bundle directory so a
    // new file never collides with one left behind by a gap (e.g. scratch2
    // deleted while scratch1 and scratch3 still exist).
    this.scratchCounter = this.findHighestScratchIndex();
  }

  /**
   * Move any `*.al` sitting loose directly in scratchDir into its own
   * same-named subdirectory (e.g. `scratch1.al` -> `scratch1/scratch1.al`).
   * Safe to run every time the manager is constructed: once a file has been
   * moved it is no longer a loose file, so a second pass finds nothing left
   * to do. Never overwrites an existing target — a loose file whose target
   * directory already holds a same-named file is left in place untouched.
   */
  private migrateLooseScratchFiles(): void {
    const entries = fs.readdirSync(this.scratchDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.al')) continue;
      const baseName = path.parse(entry.name).name;
      const loosePath = path.join(this.scratchDir, entry.name);
      const targetDir = path.join(this.scratchDir, baseName);
      const targetPath = path.join(targetDir, entry.name);
      if (fs.existsSync(targetPath)) {
        // Target already claimed — leave the loose file alone rather than
        // clobbering whatever is already bundled there.
        continue;
      }
      fs.mkdirSync(targetDir, { recursive: true });
      fs.renameSync(loosePath, targetPath);
    }
  }

  /** Highest `scratchN` bundle-directory index currently under scratchDir (0 if none). */
  private findHighestScratchIndex(): number {
    const entries = fs.readdirSync(this.scratchDir, { withFileTypes: true });
    let highest = 0;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const match = SCRATCH_BUNDLE_NAME_REGEX.exec(entry.name);
      if (match) {
        highest = Math.max(highest, parseInt(match[1], 10));
      }
    }
    return highest;
  }

  async newScratchFile(extensionPath: string): Promise<vscode.TextEditor> {
    this.scratchCounter++;
    const fileName = `scratch${this.scratchCounter}.al`;
    const bundleDir = path.join(this.scratchDir, `scratch${this.scratchCounter}`);
    fs.mkdirSync(bundleDir, { recursive: true });
    const filePath = path.join(bundleDir, fileName);

    // Read template
    const templatePath = path.join(extensionPath, 'resources', 'scratch-template.al');
    let template: string;
    if (fs.existsSync(templatePath)) {
      template = fs.readFileSync(templatePath, 'utf-8');
    } else {
      template = `codeunit 50000 Scratch\n{\n    procedure Run()\n    begin\n        Message('Hello from ALchemist');\n    end;\n}`;
    }

    fs.writeFileSync(filePath, template, 'utf-8');

    const doc = await vscode.workspace.openTextDocument(filePath);
    return vscode.window.showTextDocument(doc);
  }

  /** The id of the app `filePath` runs against, as picked in the line-1 lens. */
  getAppId(filePath: string): string | undefined {
    return this.state?.get<string>(APP_ID_KEY + filePath);
  }

  /** Stores the app of `filePath`. Undefined makes it standalone and removes the key. */
  async setAppId(filePath: string, appId: string | undefined): Promise<void> {
    await this.state?.update(APP_ID_KEY + filePath, appId);
  }

  /** Every scratch file, newest first. */
  listScratchFiles(): ScratchFileEntry[] {
    const files: Array<{ file: ScratchFileEntry; mtimeMs: number }> = [];
    for (const entry of fs.readdirSync(this.scratchDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.scratchDir, entry.name);
      const name = fs.readdirSync(dir).find(f => f.endsWith('.al'));
      if (!name) continue;
      const filePath = path.join(dir, name);
      const { mtime, mtimeMs } = fs.statSync(filePath);
      // ponytail: naive, no parser. The first non-blank line after the first `begin`, also one in a comment.
      const body = fs.readFileSync(filePath, 'utf-8').split(/\bbegin\b/i)[1] ?? '';
      const description = (body.split('\n').find(line => line.trim()) ?? '').trim().slice(0, 60);
      files.push({ file: { path: filePath, label: name, description, detail: mtime.toLocaleString() }, mtimeMs });
    }
    return files.sort((a, b) => b.mtimeMs - a.mtimeMs).map(f => f.file);
  }

  /** Open Scratch File...: a pick of the scratch files, or New Scratch File when there is none. */
  async openScratchFile(extensionPath: string): Promise<void> {
    const files = this.listScratchFiles();
    const pick = await vscode.window.showQuickPick<vscode.QuickPickItem & { path?: string }>(
      files.length > 0 ? files : [{ label: NEW_SCRATCH_FILE }],
      { placeHolder: 'Open a scratch file', matchOnDescription: true },
    );
    if (!pick) return;
    if (!pick.path) {
      await this.newScratchFile(extensionPath);
      return;
    }
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(pick.path));
  }

  async deleteScratchFile(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isScratchFile(editor.document.uri.fsPath, this.scratchDir)) {
      vscode.window.showWarningMessage('No active scratch file to delete.');
      return;
    }

    const filePath = editor.document.uri.fsPath;
    const answer = await vscode.window.showWarningMessage(
      `Delete ${path.basename(filePath)}? This cannot be undone.`, { modal: true }, 'Delete');
    if (answer !== 'Delete') return;
    await this.discard(filePath);
  }

  /** Closes the active scratch editor without a save prompt, then removes the file, its app.json, the empty bundle dir and the stored app id. */
  private async discard(filePath: string): Promise<void> {
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    fs.rmSync(filePath, { force: true });
    fs.rmSync(path.join(getScratchBundleDir(filePath), 'app.json'), { force: true });
    this.removeEmptyBundleDir(filePath);
    await this.setAppId(filePath, undefined);
  }

  /** Remove a scratch file's bundle directory, but only if it is now empty and genuinely inside scratchDir. */
  private removeEmptyBundleDir(scratchFilePath: string): void {
    const bundleDir = getScratchBundleDir(scratchFilePath);
    // Never remove scratchDir itself, and never step outside it.
    if (!isScratchFile(bundleDir, this.scratchDir)) { return; }
    if (!fs.existsSync(bundleDir)) return;
    if (fs.readdirSync(bundleDir).length === 0) {
      fs.rmdirSync(bundleDir);
    }
  }

  /** Move Scratch File to Workspace...: writes the buffer to the picked path, then removes the scratch copy. */
  async saveScratchAs(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isScratchFile(editor.document.uri.fsPath, this.scratchDir)) {
      vscode.window.showWarningMessage('No active scratch file to move.');
      return;
    }

    const uri = await vscode.window.showSaveDialog({
      title: 'Move Scratch File to Workspace',
      filters: { 'AL Files': ['al'] },
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
    });
    if (!uri) return;
    // The scratch copy is removed below, so the target must not be it.
    if (isScratchFile(uri.fsPath, this.scratchDir)) {
      vscode.window.showWarningMessage('Pick a folder outside the scratch folder.');
      return;
    }

    try {
      fs.writeFileSync(uri.fsPath, editor.document.getText(), 'utf-8');
    } catch (err: any) {
      vscode.window.showErrorMessage(`The scratch file was not moved: ${err.message}`);
      return;
    }
    // Close while the scratch editor is still the active one: after the target opens, the target would close.
    await this.discard(editor.document.uri.fsPath);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  }

  getScratchDir(): string {
    return this.scratchDir;
  }
}
