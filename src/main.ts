import * as fs from "node:fs";
import * as path from "node:path";
import { FileSystemAdapter, Notice, Plugin, WorkspaceWindow } from "obsidian";
import {
  generateBadgeIco,
  icoBufferToPreviewDataUrl,
  imageBlobToIco,
  isValidIcoBuffer,
} from "./icon-codec.ts";
import {
  buildVaultIdentity,
  deriveDefaultBadgeColor,
  deriveDefaultBadgeText,
} from "./identity.ts";
import { TaskbarVaultsSettingTab } from "./settings.ts";
import {
  DEFAULT_SETTINGS,
  SETTINGS_SCHEMA_VERSION,
  type PluginSettings,
  type TaskbarDiagnostics,
  type VaultIdentity,
} from "./types.ts";
import {
  applyIdentityToWindow,
  isWindowsPlatform,
  resetWindowIdentity,
} from "./win-taskbar.ts";

const ICON_FILENAME = "vault-icon.ico";
const CUSTOM_SOURCE_FILENAME = "custom-source.bin";
const CUSTOM_ICO_BACKUP_FILENAME = "custom-icon.ico";

export default class TaskbarVaultsPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  private trackedPopouts = new Set<Window>();
  private lastAppliedAt = "";
  private lastError = "";
  private appliedWindowCount = 0;
  private applied = false;
  private isApplying = false;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.addSettingTab(new TaskbarVaultsSettingTab(this.app, this));

    this.addCommand({
      id: "reapply-taskbar-identity",
      name: "Re-apply taskbar identity",
      callback: async () => {
        await this.refreshTaskbar({ regenerateIcon: true, notify: true });
      },
    });

    this.addCommand({
      id: "pick-custom-taskbar-icon",
      name: "Pick custom taskbar icon",
      callback: () => {
        this.promptAndImportIconFile();
      },
    });

    this.registerEvent(
      this.app.workspace.on("window-open", (_wsWin: WorkspaceWindow, win: Window) => {
        this.trackedPopouts.add(win);
        if (this.settings.enabled && this.settings.applyToPopouts) {
          this.applyToSingleWindow(win);
        }
      }),
    );

    this.registerEvent(
      this.app.workspace.on("window-close", (_wsWin: WorkspaceWindow, win: Window) => {
        this.trackedPopouts.delete(win);
      }),
    );

    // First pass during onload for fast taskbar grouping on startup
    await this.refreshTaskbar({ regenerateIcon: false, notify: false });

    // Second reinforcement pass after workspace layout settles
    this.app.workspace.onLayoutReady(() => {
      void this.refreshTaskbar({ regenerateIcon: false, notify: false });
    });
  }

  onunload(): void {
    if (isWindowsPlatform()) {
      for (const win of this.getTargetWindows(true)) {
        resetWindowIdentity(win);
      }
    }
    this.trackedPopouts.clear();
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<PluginSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded ?? {});
    if (this.settings.settingsVersion !== SETTINGS_SCHEMA_VERSION) {
      this.settings.settingsVersion = SETTINGS_SCHEMA_VERSION;
      await this.saveSettings();
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  getVaultBasePath(): string {
    const adapter = this.app.vault.adapter;
    if (adapter instanceof FileSystemAdapter) {
      return adapter.getBasePath();
    }
    const maybeAdapter = adapter as unknown as { getBasePath?: () => string };
    if (typeof maybeAdapter.getBasePath === "function") {
      return maybeAdapter.getBasePath();
    }
    return "";
  }

  getPluginDirPath(): string {
    const base = this.getVaultBasePath();
    if (!base) return "";
    return path.join(base, this.app.vault.configDir, "plugins", this.manifest.id);
  }

  getActiveIconPath(): string {
    const dir = this.getPluginDirPath();
    return dir ? path.join(dir, ICON_FILENAME) : "";
  }

  private getCustomSourcePath(): string {
    const dir = this.getPluginDirPath();
    return dir ? path.join(dir, CUSTOM_SOURCE_FILENAME) : "";
  }

  private getCustomIcoBackupPath(): string {
    const dir = this.getPluginDirPath();
    return dir ? path.join(dir, CUSTOM_ICO_BACKUP_FILENAME) : "";
  }

  getVaultIdentity(): VaultIdentity {
    const vaultName = this.app.vault.getName();
    const basePath = this.getVaultBasePath() || vaultName;
    const execPath = typeof process !== "undefined" ? process.execPath : "";
    return buildVaultIdentity(
      vaultName,
      basePath,
      execPath,
      this.settings.displayNameOverride,
      isWindowsPlatform(),
    );
  }

  getEffectiveBadgeParams(): { text: string; bg: string; fg: string } {
    const identity = this.getVaultIdentity();
    const defaultColor = deriveDefaultBadgeColor(identity.hash8);
    const defaultText = deriveDefaultBadgeText(this.app.vault.getName());
    return {
      text: this.settings.badgeText.trim() || defaultText,
      bg: this.settings.badgeBgColor.trim() || defaultColor.bg,
      fg: this.settings.badgeFgColor.trim() || defaultColor.fg,
    };
  }

  hasCustomIconStored(): boolean {
    const sourcePath = this.getCustomSourcePath();
    const icoBackupPath = this.getCustomIcoBackupPath();
    return (
      (Boolean(sourcePath) && fs.existsSync(sourcePath)) ||
      (Boolean(icoBackupPath) && fs.existsSync(icoBackupPath))
    );
  }

  getIconPreviewDataUrl(): string | null {
    const iconPath = this.getActiveIconPath();
    if (!iconPath || !fs.existsSync(iconPath)) return null;
    try {
      const bytes = fs.readFileSync(iconPath);
      return icoBufferToPreviewDataUrl(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    } catch {
      return null;
    }
  }

  private ensurePluginDir(): string {
    const dir = this.getPluginDirPath();
    if (!dir) {
      throw new Error("Unable to resolve local vault filesystem path.");
    }
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  private async ensureActiveIconFile(forceRegenerate: boolean): Promise<string | undefined> {
    if (this.settings.iconMode === "obsidian-default") {
      return undefined;
    }

    const iconPath = this.getActiveIconPath();
    if (!iconPath) return undefined;

    if (this.settings.iconMode === "custom-image") {
      const sourcePath = this.getCustomSourcePath();
      const icoBackupPath = this.getCustomIcoBackupPath();

      if (sourcePath && fs.existsSync(sourcePath) && (forceRegenerate || !fs.existsSync(iconPath))) {
        const raw = fs.readFileSync(sourcePath);
        const blob = new Blob([raw]);
        const icoBytes = await imageBlobToIco(blob, this.settings.customImageFit);
        this.ensurePluginDir();
        fs.writeFileSync(iconPath, icoBytes);
        return iconPath;
      }

      if (icoBackupPath && fs.existsSync(icoBackupPath) && (forceRegenerate || !fs.existsSync(iconPath))) {
        this.ensurePluginDir();
        fs.copyFileSync(icoBackupPath, iconPath);
        return iconPath;
      }

      if (fs.existsSync(iconPath)) {
        return iconPath;
      }
      // No custom icon uploaded yet: fall back to generating a clean auto-badge
    }

    if (forceRegenerate || !fs.existsSync(iconPath)) {
      const { text, bg, fg } = this.getEffectiveBadgeParams();
      const icoBytes = await generateBadgeIco(text, bg, fg, this.settings.badgeShape);
      this.ensurePluginDir();
      fs.writeFileSync(iconPath, icoBytes);
    }

    return fs.existsSync(iconPath) ? iconPath : undefined;
  }

  /**
   * Imports a user-selected .ico or raster/SVG image, stores a self-contained copy
   * inside the plugin directory, switches to custom-image mode, and applies immediately.
   */
  async importIconFile(file: File): Promise<void> {
    this.ensurePluginDir();
    const iconPath = this.getActiveIconPath();
    const sourcePath = this.getCustomSourcePath();
    const icoBackupPath = this.getCustomIcoBackupPath();
    const rawBuf = new Uint8Array(await file.arrayBuffer());
    const lowerName = file.name.toLowerCase();

    if (lowerName.endsWith(".ico")) {
      if (!isValidIcoBuffer(rawBuf)) {
        throw new Error("The selected .ico file appears corrupted or invalid.");
      }
      fs.writeFileSync(icoBackupPath, rawBuf);
      fs.writeFileSync(iconPath, rawBuf);
      if (fs.existsSync(sourcePath)) {
        try {
          fs.unlinkSync(sourcePath);
        } catch {
          // Non-fatal cleanup error
        }
      }
    } else {
      const icoBytes = await imageBlobToIco(file, this.settings.customImageFit);
      fs.writeFileSync(sourcePath, rawBuf);
      fs.writeFileSync(iconPath, icoBytes);
      if (fs.existsSync(icoBackupPath)) {
        try {
          fs.unlinkSync(icoBackupPath);
        } catch {
          // Non-fatal cleanup error
        }
      }
    }

    this.settings.iconMode = "custom-image";
    this.settings.customIconSourceName = path.basename(file.name);
    this.settings.customIconVersion = Date.now();
    await this.saveSettings();
    await this.refreshTaskbar({ regenerateIcon: false, notify: true });
  }

  promptAndImportIconFile(onComplete?: () => void, targetDoc?: Document): void {
    const doc = targetDoc ?? document;
    const input = doc.createElement("input");
    input.type = "file";
    input.accept = ".ico,.png,.jpg,.jpeg,.webp,.svg,image/*";
    input.style.position = "fixed";
    input.style.left = "-9999px";
    input.style.opacity = "0";

    const cleanup = () => {
      if (input.parentNode) {
        input.parentNode.removeChild(input);
      }
    };

    input.addEventListener("change", () => {
      const file = input.files?.[0];
      cleanup();
      if (!file) return;
      void this.importIconFile(file)
        .then(() => {
          onComplete?.();
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.lastError = msg;
          new Notice(`Taskbar Vaults: ${msg}`);
        });
    });

    input.addEventListener("cancel", cleanup);
    doc.body.appendChild(input);
    input.click();
  }

  private getTargetWindows(includePopouts: boolean): Window[] {
    const set = new Set<Window>();
    set.add(window);

    if (includePopouts) {
      for (const win of this.trackedPopouts) {
        if (!win.closed) {
          set.add(win);
        }
      }
      this.app.workspace.iterateAllLeaves((leaf) => {
        const leafWin = leaf.view?.containerEl?.win;
        if (leafWin && !leafWin.closed) {
          set.add(leafWin);
        }
      });
    }

    return Array.from(set);
  }

  registerAuxiliaryWindow(win: Window | null | undefined): void {
    if (!win || win === window || win.closed) return;
    this.trackedPopouts.add(win);
    if (this.settings.enabled && this.settings.applyToPopouts) {
      this.applyToSingleWindow(win);
    }
  }

  private applyToSingleWindow(win: Window): boolean {
    if (!isWindowsPlatform() || !this.settings.enabled) return false;
    const identity = this.getVaultIdentity();
    const iconPath =
      this.settings.iconMode === "obsidian-default" ? undefined : this.getActiveIconPath();
    const fallbackExec =
      this.settings.iconMode === "obsidian-default" ? process.execPath : undefined;
    const res = applyIdentityToWindow(win, identity, iconPath, fallbackExec);
    if (!res.ok && res.error) {
      this.lastError = res.error;
    }
    return res.ok;
  }

  async refreshTaskbar(options?: { regenerateIcon?: boolean; notify?: boolean }): Promise<void> {
    if (this.isApplying) return;
    this.isApplying = true;
    try {
      const regenerateIcon = options?.regenerateIcon ?? false;
      const notify = options?.notify ?? false;

      if (!isWindowsPlatform()) {
        this.applied = false;
        this.appliedWindowCount = 0;
        this.lastError = "";
        if (notify) {
          new Notice("Taskbar Vaults is only active on Windows.");
        }
        return;
      }

      if (!this.settings.enabled) {
        for (const win of this.getTargetWindows(true)) {
          resetWindowIdentity(win);
        }
        this.applied = false;
        this.appliedWindowCount = 0;
        this.lastError = "";
        this.lastAppliedAt = new Date().toISOString();
        if (notify) {
          new Notice("Taskbar Vaults disabled: restored default Obsidian grouping.");
        }
        return;
      }

      const iconPath = await this.ensureActiveIconFile(regenerateIcon);
      const identity = this.getVaultIdentity();
      const fallbackExec =
        this.settings.iconMode === "obsidian-default" ? process.execPath : undefined;

      const windows = this.getTargetWindows(this.settings.applyToPopouts);
      let okCount = 0;
      let firstError = "";

      for (const win of windows) {
        const res = applyIdentityToWindow(win, identity, iconPath, fallbackExec);
        if (res.ok) {
          okCount++;
        } else if (!firstError && res.error) {
          firstError = res.error;
        }
      }

      // If pop-out grouping was turned off, reset open pop-out windows cleanly
      if (!this.settings.applyToPopouts) {
        for (const win of this.getTargetWindows(true)) {
          if (win !== window) {
            resetWindowIdentity(win);
          }
        }
      }

      this.appliedWindowCount = okCount;
      this.applied = okCount > 0;
      this.lastError = firstError;
      this.lastAppliedAt = new Date().toISOString();

      if (regenerateIcon) {
        this.settings.customIconVersion = Date.now();
        await this.saveSettings();
      }

      if (notify) {
        if (this.applied) {
          new Notice(`Taskbar Vaults applied (${identity.relaunchDisplayName}).`);
        } else {
          new Notice(`Taskbar Vaults failed: ${firstError || "unknown error"}`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.applied = false;
      if (options?.notify) {
        new Notice(`Taskbar Vaults error: ${msg}`);
      }
    } finally {
      this.isApplying = false;
    }
  }

  async resetToDefaults(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS };
    await this.saveSettings();
    await this.refreshTaskbar({ regenerateIcon: true, notify: true });
  }

  getDiagnostics(): TaskbarDiagnostics {
    const identity = this.getVaultIdentity();
    const iconPath =
      this.settings.iconMode === "obsidian-default"
        ? `${process.execPath},0`
        : this.getActiveIconPath();
    const iconExists =
      this.settings.iconMode === "obsidian-default"
        ? Boolean(process.execPath && fs.existsSync(process.execPath))
        : Boolean(iconPath && fs.existsSync(iconPath));

    return {
      pluginVersion: this.manifest.version,
      platform: typeof process !== "undefined" ? process.platform : "unknown",
      supported: isWindowsPlatform(),
      applied: this.applied,
      appId: identity.appId,
      relaunchCommand: identity.relaunchCommand,
      relaunchDisplayName: identity.relaunchDisplayName,
      iconPath,
      iconExists,
      appliedWindowCount: this.appliedWindowCount,
      lastAppliedAt: this.lastAppliedAt,
      lastError: this.lastError,
    };
  }
}
