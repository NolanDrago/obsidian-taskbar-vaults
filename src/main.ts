import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { FileSystemAdapter, Notice, Plugin, WorkspaceWindow } from "obsidian";
import {
  generateBadgeIco,
  icoBufferToImageBlob,
  icoBufferToPreviewDataUrl,
  imageBlobToIco,
  isValidIcoBuffer,
  STANDARD_ICO_SIZES,
} from "./icon-codec.ts";
import { getMessages, type Messages } from "./i18n.ts";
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
  applyIdentityToWindows,
  extractExecutableIconPng,
  isWindowsPlatform,
  resetWindowIdentity,
} from "./win-taskbar.ts";

const LEGACY_ICON_FILENAME = "vault-icon.ico";
const HASHED_ICON_PREFIX = "vault-icon-";
const CUSTOM_SOURCE_FILENAME = "custom-source.bin";
const CUSTOM_ICO_BACKUP_FILENAME = "custom-icon.ico";

export interface RefreshTaskbarOptions {
  regenerateIcon?: boolean;
  notify?: boolean;
  forceTaskbarRefresh?: boolean;
}

export default class TaskbarVaultsPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  private trackedPopouts = new Set<Window>();
  private lastAppliedAt = "";
  private lastError = "";
  private appliedWindowCount = 0;
  private applied = false;
  private isApplying = false;
  private pendingRefresh: RefreshTaskbarOptions | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.addSettingTab(new TaskbarVaultsSettingTab(this.app, this));

    this.addCommand({
      id: "reapply-taskbar-identity",
      name: this.t().cmdReapply,
      callback: async () => {
        await this.refreshTaskbar({
          regenerateIcon: true,
          notify: true,
          forceTaskbarRefresh: true,
        });
      },
    });

    this.addCommand({
      id: "pick-custom-taskbar-icon",
      name: this.t().cmdPickIcon,
      callback: () => {
        this.promptAndImportIconFile();
      },
    });

    this.registerEvent(
      this.app.workspace.on("window-open", (_wsWin: WorkspaceWindow, win: Window) => {
        this.trackedPopouts.add(win);
        if (this.settings.enabled && this.settings.applyToPopouts) {
          this.applyToSingleWindow(win, false);
        }
      }),
    );

    this.registerEvent(
      this.app.workspace.on("window-close", (_wsWin: WorkspaceWindow, win: Window) => {
        this.trackedPopouts.delete(win);
      }),
    );

    // First pass during onload for fast taskbar grouping on startup
    await this.refreshTaskbar({ regenerateIcon: false, notify: false, forceTaskbarRefresh: false });

    // Second reinforcement pass after workspace layout settles
    this.app.workspace.onLayoutReady(() => {
      void this.refreshTaskbar({ regenerateIcon: false, notify: false, forceTaskbarRefresh: false });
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
    const loaded = (await this.loadData()) as (Partial<PluginSettings> & { iconLayout?: string }) | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded ?? {});

    let migrated = false;
    if (loaded?.iconLayout === "corner-overlay") {
      if (this.settings.iconMode === "custom-image") {
        this.settings.iconMode = "obsidian-default";
        this.settings.obsidianOverlay = "custom-image";
        migrated = true;
      } else if (this.settings.iconMode === "auto-badge") {
        this.settings.iconMode = "obsidian-default";
        this.settings.obsidianOverlay = "auto-badge";
        migrated = true;
      }
    }
    if ("iconLayout" in (this.settings as unknown as Record<string, unknown>)) {
      delete (this.settings as unknown as Record<string, unknown>).iconLayout;
      migrated = true;
    }

    if (this.settings.settingsVersion !== SETTINGS_SCHEMA_VERSION || migrated) {
      this.settings.settingsVersion = SETTINGS_SCHEMA_VERSION;
      await this.saveSettings();
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  t(): Messages {
    return getMessages(this.settings.language);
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
    if (!dir) return "";
    const configured = this.settings.activeIconFilename.trim();
    if (configured) {
      const candidate = path.join(dir, path.basename(configured));
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    const legacy = path.join(dir, LEGACY_ICON_FILENAME);
    if (fs.existsSync(legacy)) {
      return legacy;
    }
    return configured ? path.join(dir, path.basename(configured)) : legacy;
  }

  private getCustomSourcePath(): string {
    const dir = this.getPluginDirPath();
    return dir ? path.join(dir, CUSTOM_SOURCE_FILENAME) : "";
  }

  private getCustomIcoBackupPath(): string {
    const dir = this.getPluginDirPath();
    return dir ? path.join(dir, CUSTOM_ICO_BACKUP_FILENAME) : "";
  }

  private removeFileQuietly(filePath: string): void {
    if (!filePath) return;
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Ignore cleanup errors (e.g. Explorer momentarily locking an older .ico)
    }
  }

  private cleanupOldVersionedIcons(keepFilename: string): void {
    const dir = this.getPluginDirPath();
    if (!dir || !fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir)) {
        const isManagedIcon =
          entry === LEGACY_ICON_FILENAME ||
          (entry.startsWith(HASHED_ICON_PREFIX) && entry.endsWith(".ico"));
        if (isManagedIcon && entry !== keepFilename) {
          this.removeFileQuietly(path.join(dir, entry));
        }
      }
    } catch {
      // Non-fatal cleanup error
    }
  }

  /**
   * Writes the active ICO under a unique content-hashed filename (vault-icon-<hash8>-<nonce>.ico)
   * so Windows Shell & Electron never serve a stale cached bitmap—even when switching back
   * to an earlier color or re-uploading the same file.
   */
  private writeVersionedActiveIcon(icoBytes: Uint8Array): string {
    const dir = this.ensurePluginDir();
    const contentHash = createHash("sha256").update(icoBytes).digest("hex").slice(0, 8);
    const nonce = Date.now().toString(36).slice(-4);
    const filename = `${HASHED_ICON_PREFIX}${contentHash}-${nonce}.ico`;
    const targetPath = path.join(dir, filename);

    fs.writeFileSync(targetPath, icoBytes);

    this.settings.activeIconFilename = filename;
    this.settings.customIconVersion = Date.now();
    this.cleanupOldVersionedIcons(filename);
    return targetPath;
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
      throw new Error(this.t().errNoVaultPath);
    }
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  usesPureObsidianIcon(): boolean {
    if (this.settings.iconMode !== "obsidian-default") {
      return false;
    }
    if (this.settings.obsidianOverlay === "none") {
      return true;
    }
    if (this.settings.obsidianOverlay === "custom-image" && !this.hasCustomIconStored()) {
      return true;
    }
    return false;
  }

  private getEffectiveIconPlan():
    | { kind: "obsidian-default" }
    | { kind: "custom-image"; layout: "full" | "corner-overlay" }
    | { kind: "auto-badge"; layout: "full" | "corner-overlay" } {
    if (this.settings.iconMode === "obsidian-default") {
      if (this.settings.obsidianOverlay === "custom-image") {
        return { kind: "custom-image", layout: "corner-overlay" };
      }
      if (this.settings.obsidianOverlay === "auto-badge") {
        return { kind: "auto-badge", layout: "corner-overlay" };
      }
      return { kind: "obsidian-default" };
    }
    if (this.settings.iconMode === "custom-image") {
      return { kind: "custom-image", layout: "full" };
    }
    return { kind: "auto-badge", layout: "full" };
  }

  async getDefaultObsidianIconPreviewDataUrl(): Promise<string | null> {
    const execPath = typeof process !== "undefined" ? process.execPath : "";
    const png = await extractExecutableIconPng(execPath);
    if (!png || png.byteLength === 0) return null;
    const base64 = Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString("base64");
    return `data:image/png;base64,${base64}`;
  }

  private async getObsidianBaseIconPng(layout: "full" | "corner-overlay"): Promise<Uint8Array | null> {
    if (layout !== "corner-overlay") {
      return null;
    }
    const execPath = typeof process !== "undefined" ? process.execPath : "";
    return extractExecutableIconPng(execPath);
  }

  private async ensureActiveIconFile(forceRegenerate: boolean): Promise<string | undefined> {
    const plan = this.getEffectiveIconPlan();
    if (plan.kind === "obsidian-default") {
      return undefined;
    }

    const currentPath = this.getActiveIconPath();
    const hasCurrentHashed =
      Boolean(this.settings.activeIconFilename) &&
      Boolean(currentPath) &&
      fs.existsSync(currentPath);

    if (plan.kind === "custom-image") {
      const sourcePath = this.getCustomSourcePath();
      const icoBackupPath = this.getCustomIcoBackupPath();

      if (sourcePath && fs.existsSync(sourcePath) && (forceRegenerate || !hasCurrentHashed)) {
        const raw = fs.readFileSync(sourcePath);
        const blob = new Blob([raw]);
        const basePng = await this.getObsidianBaseIconPng(plan.layout);
        const icoBytes = await imageBlobToIco(
          blob,
          this.settings.customImageFit,
          STANDARD_ICO_SIZES,
          plan.layout,
          basePng,
        );
        const written = this.writeVersionedActiveIcon(icoBytes);
        await this.saveSettings();
        return written;
      }

      if (icoBackupPath && fs.existsSync(icoBackupPath) && (forceRegenerate || !hasCurrentHashed)) {
        const raw = fs.readFileSync(icoBackupPath);
        const rawIco = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        let finalIco: Uint8Array = rawIco;
        if (plan.layout === "corner-overlay") {
          const blob = icoBufferToImageBlob(rawIco);
          if (blob) {
            const basePng = await this.getObsidianBaseIconPng("corner-overlay");
            finalIco = await imageBlobToIco(
              blob,
              this.settings.customImageFit,
              STANDARD_ICO_SIZES,
              "corner-overlay",
              basePng,
            );
          }
        }
        const written = this.writeVersionedActiveIcon(finalIco);
        await this.saveSettings();
        return written;
      }

      if (!this.hasCustomIconStored()) {
        if (plan.layout === "corner-overlay") {
          return undefined;
        }
        // Full custom-image mode with no image uploaded yet: fall back to generating a clean auto-badge
      } else if (hasCurrentHashed) {
        return currentPath;
      }
    }

    if (forceRegenerate || !hasCurrentHashed) {
      const { text, bg, fg } = this.getEffectiveBadgeParams();
      const basePng = await this.getObsidianBaseIconPng(plan.layout);
      const icoBytes = await generateBadgeIco(
        text,
        bg,
        fg,
        this.settings.badgeShape,
        STANDARD_ICO_SIZES,
        plan.layout,
        basePng,
      );
      const written = this.writeVersionedActiveIcon(icoBytes);
      await this.saveSettings();
      return written;
    }

    return fs.existsSync(currentPath) ? currentPath : undefined;
  }

  /**
   * Imports a user-selected .ico or raster/SVG image, stores a self-contained copy
   * inside the plugin directory, and applies immediately.
   * When invoked from Obsidian-default mode, stays in Obsidian-default with a top-right corner overlay.
   */
  async importIconFile(file: File): Promise<void> {
    this.ensurePluginDir();
    const sourcePath = this.getCustomSourcePath();
    const icoBackupPath = this.getCustomIcoBackupPath();
    const rawBuf = new Uint8Array(await file.arrayBuffer());
    const lowerName = file.name.toLowerCase();

    const useCornerOverlay = this.settings.iconMode === "obsidian-default";
    const layout: "full" | "corner-overlay" = useCornerOverlay ? "corner-overlay" : "full";
    const basePng = await this.getObsidianBaseIconPng(layout);

    if (lowerName.endsWith(".ico")) {
      if (!isValidIcoBuffer(rawBuf)) {
        throw new Error(this.t().errInvalidIco);
      }
      fs.writeFileSync(icoBackupPath, rawBuf);
      this.removeFileQuietly(sourcePath);
      let finalIco: Uint8Array = rawBuf;
      if (useCornerOverlay) {
        const blob = icoBufferToImageBlob(rawBuf);
        if (blob) {
          finalIco = await imageBlobToIco(
            blob,
            this.settings.customImageFit,
            STANDARD_ICO_SIZES,
            "corner-overlay",
            basePng,
          );
        }
      }
      this.writeVersionedActiveIcon(finalIco);
    } else {
      const icoBytes = await imageBlobToIco(
        file,
        this.settings.customImageFit,
        STANDARD_ICO_SIZES,
        layout,
        basePng,
      );
      fs.writeFileSync(sourcePath, rawBuf);
      this.removeFileQuietly(icoBackupPath);
      this.writeVersionedActiveIcon(icoBytes);
    }

    if (useCornerOverlay) {
      this.settings.obsidianOverlay = "custom-image";
    } else {
      this.settings.iconMode = "custom-image";
    }
    this.settings.customIconSourceName = path.basename(file.name);
    await this.saveSettings();
    await this.refreshTaskbar({
      regenerateIcon: false,
      notify: true,
      forceTaskbarRefresh: true,
    });
  }

  /**
   * Removes the stored custom image and restores the fallback icon for the current mode.
   */
  async clearCustomIcon(): Promise<void> {
    this.removeFileQuietly(this.getCustomSourcePath());
    this.removeFileQuietly(this.getCustomIcoBackupPath());
    this.settings.customIconSourceName = "";
    if (this.settings.iconMode === "obsidian-default") {
      this.settings.obsidianOverlay = "none";
    } else {
      this.settings.iconMode = "auto-badge";
    }
    this.settings.activeIconFilename = "";
    await this.saveSettings();
    await this.refreshTaskbar({
      regenerateIcon: true,
      notify: true,
      forceTaskbarRefresh: true,
    });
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
    if (this.trackedPopouts.has(win)) return;
    this.trackedPopouts.add(win);
    if (!this.isApplying && this.settings.enabled && this.settings.applyToPopouts) {
      this.applyToSingleWindow(win, false);
    }
  }

  private applyToSingleWindow(win: Window, forceTaskbarRefresh: boolean): boolean {
    if (!isWindowsPlatform() || !this.settings.enabled) return false;
    const identity = this.getVaultIdentity();
    const pureDefault = this.usesPureObsidianIcon();
    const iconPath = pureDefault ? undefined : this.getActiveIconPath();
    const fallbackExec = pureDefault ? process.execPath : undefined;
    const res = applyIdentityToWindow(win, identity, {
      iconPath,
      fallbackExecIconPath: fallbackExec,
      forceTaskbarRefresh,
    });
    if (!res.ok && res.error) {
      this.lastError = res.error;
    }
    return res.ok;
  }

  async refreshTaskbar(options?: RefreshTaskbarOptions): Promise<void> {
    if (this.isApplying) {
      const prev = this.pendingRefresh;
      this.pendingRefresh = {
        regenerateIcon: Boolean(prev?.regenerateIcon || options?.regenerateIcon),
        notify: Boolean(prev?.notify || options?.notify),
        forceTaskbarRefresh: Boolean(prev?.forceTaskbarRefresh || options?.forceTaskbarRefresh),
      };
      return;
    }

    this.isApplying = true;
    try {
      const regenerateIcon = options?.regenerateIcon ?? false;
      const notify = options?.notify ?? false;
      const forceTaskbarRefresh = options?.forceTaskbarRefresh ?? regenerateIcon;

      if (!isWindowsPlatform()) {
        this.applied = false;
        this.appliedWindowCount = 0;
        this.lastError = "";
        if (notify) {
          new Notice(this.t().noticeWindowsOnly);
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
          new Notice(this.t().noticeDisabled);
        }
        return;
      }

      const iconPath = await this.ensureActiveIconFile(regenerateIcon);
      const identity = this.getVaultIdentity();
      const fallbackExec = !iconPath ? process.execPath : undefined;

      const windows = this.getTargetWindows(this.settings.applyToPopouts);
      const { okCount, firstError } = await applyIdentityToWindows(windows, identity, {
        iconPath,
        fallbackExecIconPath: fallbackExec,
        forceTaskbarRefresh,
      });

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

      if (notify) {
        const msg = this.t();
        if (this.applied) {
          new Notice(msg.noticeApplied(identity.relaunchDisplayName));
        } else {
          new Notice(msg.noticeFailed(firstError));
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.applied = false;
      if (options?.notify) {
        new Notice(this.t().noticeError(msg));
      }
    } finally {
      this.isApplying = false;
      const queued = this.pendingRefresh;
      this.pendingRefresh = null;
      if (queued) {
        await this.refreshTaskbar(queued);
      }
    }
  }

  async resetToDefaults(): Promise<void> {
    const keepLanguage = this.settings.language;
    this.removeFileQuietly(this.getCustomSourcePath());
    this.removeFileQuietly(this.getCustomIcoBackupPath());
    this.cleanupOldVersionedIcons("");
    this.settings = { ...DEFAULT_SETTINGS, language: keepLanguage };
    await this.saveSettings();
    await this.refreshTaskbar({
      regenerateIcon: true,
      notify: true,
      forceTaskbarRefresh: true,
    });
  }

  getDiagnostics(): TaskbarDiagnostics {
    const identity = this.getVaultIdentity();
    const pureDefault = this.usesPureObsidianIcon();
    const iconPath = pureDefault
      ? `${process.execPath},0`
      : this.getActiveIconPath();
    const iconExists = pureDefault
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
