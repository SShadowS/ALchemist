// The line-1 lens of a scratch file: which app it runs against, and the pick that changes it.
import * as vscode from 'vscode';
import { AlApp } from '../workspace/types';
import { ScratchManager, isScratchFile, scratchAppFor } from './scratchManager';

export class ScratchAppLens implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  /** `run` reruns a scratch file after its app changed. */
  constructor(
    private readonly manager: ScratchManager,
    private readonly apps: () => AlApp[],
    private readonly run: (filePath: string) => unknown,
  ) {}

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const filePath = document.uri.fsPath;
    if (!isScratchFile(filePath, this.manager.getScratchDir())) { return []; }
    const app = scratchAppFor(this.apps(), this.manager.getAppId(filePath));
    return [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
      title: app ? `Runs against: ${app.name}` : 'Runs standalone',
      command: 'alchemist.selectScratchApp',
      arguments: [filePath],
    })];
  }

  /** The apps of the workspace changed: a stored app may have left or come back. */
  refresh(): void {
    this.changed.fire();
  }

  /** Select Scratch App...: the lens passes its file, the palette means the active editor. */
  async select(filePath = vscode.window.activeTextEditor?.document.uri.fsPath): Promise<void> {
    if (!filePath || !isScratchFile(filePath, this.manager.getScratchDir())) {
      vscode.window.showWarningMessage('No active scratch file.');
      return;
    }
    const pick = await vscode.window.showQuickPick<vscode.QuickPickItem & { appId?: string }>(
      [{ label: 'Standalone' }, ...this.apps().map(a => ({ label: a.name, description: a.path, appId: a.id }))],
      { placeHolder: 'The app this scratch file runs against' },
    );
    if (!pick) { return; }
    await this.manager.setAppId(filePath, pick.appId);
    this.changed.fire();
    await this.run(filePath);
  }

  dispose(): void {
    this.changed.dispose();
  }
}
