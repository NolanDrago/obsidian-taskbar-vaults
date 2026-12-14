import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { apiVersion, FileSystemAdapter, Notice, Plugin, WorkspaceWindow } from "obsidian";
import {
  generateBadgeIco,
  generateTintedObsidianIco,
  icoBufferToImageBlob,
  icoBufferToPreviewDataUrl,
  imageBlobToIco,
  inspectIcoBuffer,
  isValidIcoBuffer,
  normalizeHueRotate,
  STANDARD_ICO_SIZES,
} from "./icon-codec.ts";
import { getMessages, type Messages } from "./i18n.ts";
import {
  buildIconCacheSuffix,
  buildVaultIdentity,
  deriveDefaultBadgeColor,
  deriveDefaultBadgeText,
  describeVaultPathTraits,
  formatOsSummary,
  redactAppIdForDiagnostics,
  redactSensitivePaths,
} from "./identity.ts";
import {
  appendDiagnosticEvent,
  detectSyncSignals,
  inspectObsidianVaultsRegistry,
  inspectPinnedShortcuts,
  inspectPluginDirFiles,
  inspectWindowsIconCache,
  probeNativeImage,
  readDiagnosticHistory,
  runWindowsDeepProbe,
} from "./diagnostics.ts";
import { TaskbarVaultsSettingTab } from "./settings.ts";
import {
  DEFAULT_SETTINGS,
  SETTINGS_SCHEMA_VERSION,
  type PluginSettings,
  type TaskbarDiagnostics,
  type VaultIdentity,
  type WindowsDeepProbeResult,
} from "./types.ts";
import {
  applyIdentityToWindow,
  applyIdentityToWindows,
  extractExecutableIconPng,
  getLastBaseIconExtractSource,
  getLastWin32BridgeInfo,
  isWindowsPlatform,
  resetWindowIdentity,
} from "./win-taskbar.ts";

const LEGACY_ICON_FILENAME = "vault-icon.ico";
const HASHED_ICON_PREFIX = "vault-icon-";
const CUSTOM_SOURCE_FILENAME = "custom-source.bin";
const CUSTOM_ICO_BACKUP_FILENAME = "custom-icon.ico";
const APPLY_WATCHDOG_MS = 15000;

declare const __PLUGIN_VERSION__: string | undefined;
declare const __MIN_APP_VERSION__: string | undefined;

export interface RefreshTaskbarOptions {
  regenerateIcon?: boolean;
  notify?: boolean;
  forceTaskbarRefresh?: boolean;
  trigger?: string;
}

export default class TaskbarVaultsPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  private trackedPopouts = new Set<Window>();
  private lastAppliedAt = "";
  private lastError = "";
  private appliedWindowCount = 0;
  private applied = false;
  private isApplying = false;
  private applyingStartedAt = 0;
  private refreshCount = 0;
  private lastTrigger = "";
  private lastRefreshDurationMs = 0;
  private pendingRefresh: RefreshTaskbarOptions | null = null;
  private lastDeepProbe: WindowsDeepProbeResult | null = null;
  private deepProbeInFlight: Promise<WindowsDeepProbeResult> | null = null;

  private getOsBuildTag(): string {
    try {
      const rel = os.release();
      const m = rel.match(/^10\.0\.(\d+)/);
      return m ? m[1] : rel;
    } catch {
      return "unknown";
    }
  }

  private recordDiagEvent(event: string, detail: string): void {
    appendDiagnosticEvent(this.getPluginDirPath(), {
      ts: new Date().toISOString(),
      event,
      ver: this.getPluginVersion(),
      obs: typeof apiVersion === "string" && apiVersion ? apiVersion : "unknown",
      osBuild: this.getOsBuildTag(),
      detail,
    });
  }

  hasDeepProbeResult(): boolean {
    return this.lastDeepProbe !== null && this.lastDeepProbe.status !== "running";
  }

  async runDeepProbe(force: boolean = false): Promise<WindowsDeepProbeResult> {
    if (!force && this.lastDeepProbe && this.lastDeepProbe.status === "ok") {
      return this.lastDeepProbe;
    }
    if (this.deepProbeInFlight) {
      return this.deepProbeInFlight;
    }

    const identity = this.getVaultIdentity();
    const activeIconPath = this.usesPureObsidianIcon() ? "" : this.getActiveIconPath();
    const currentPid = typeof process !== "undefined" ? process.pid : 0;
    const parentPid = typeof process !== "undefined" ? process.ppid : 0;

    this.deepProbeInFlight = runWindowsDeepProbe({
      activeIconPath,
      expectedAppId: identity.appId,
      expectedHash8: identity.hash8,
      currentPid,
      parentPid,
    })
      .then((res) => {
        this.lastDeepProbe = res;
        return res;
      })
      .finally(() => {
        this.deepProbeInFlight = null;
      });

    return this.deepProbeInFlight;
  }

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
          trigger: "cmd-reapply",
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

    this.addCommand({
      id: "reset-taskbar-icon-cache",
      name: this.t().cmdResetCache,
      callback: async () => {
        await this.resetTaskbarIconCache(true);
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

    // Record startup state for cross-restart troubleshooting
    const bootIconPath = this.usesPureObsidianIcon() ? "" : this.getActiveIconPath();
    this.recordDiagEvent(
      "boot",
      `mode=${this.settings.iconMode} file=${this.settings.activeIconFilename || "<none>"} exists=${bootIconPath ? fs.existsSync(bootIconPath) : "n/a"} rev=${this.settings.appIdRevision}`,
    );

    // First pass during onload for fast taskbar grouping on startup
    await this.refreshTaskbar({
      regenerateIcon: false,
      notify: false,
      forceTaskbarRefresh: false,
      trigger: "startup",
    });

    // Second reinforcement pass after workspace layout settles
    this.app.workspace.onLayoutReady(() => {
      void this.refreshTaskbar({
        regenerateIcon: false,
        notify: false,
        forceTaskbarRefresh: false,
        trigger: "layout-ready",
      });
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

  getPluginVersion(): string {
    return typeof __PLUGIN_VERSION__ === "string" && __PLUGIN_VERSION__.trim()
      ? __PLUGIN_VERSION__
      : this.manifest.version;
  }

  getMinAppVersion(): string {
    return typeof __MIN_APP_VERSION__ === "string" && __MIN_APP_VERSION__.trim()
      ? __MIN_APP_VERSION__
      : this.manifest.minAppVersion;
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
    const removed: string[] = [];
    const failed: string[] = [];
    try {
      for (const entry of fs.readdirSync(dir)) {
        const isManagedIcon =
          entry === LEGACY_ICON_FILENAME ||
          (entry.startsWith(HASHED_ICON_PREFIX) && entry.endsWith(".ico"));
        if (isManagedIcon && entry !== keepFilename) {
          try {
            fs.unlinkSync(path.join(dir, entry));
            removed.push(entry);
          } catch {
            failed.push(entry);
          }
        }
      }
    } catch {
      // Non-fatal cleanup error
    }
    if (removed.length > 0 || failed.length > 0) {
      const parts: string[] = [];
      if (removed.length > 0) parts.push(`removed=[${removed.join(",")}]`);
      if (failed.length > 0) parts.push(`locked=[${failed.join(",")}]`);
      parts.push(`kept=${keepFilename || "<none>"}`);
      this.recordDiagEvent("icon-cleanup", parts.join(" "));
    }
  }

  /**
   * Writes the active ICO under a deterministic content-hashed filename (vault-icon-<hash8>.ico).
   * Using a pure content hash keeps pinned taskbar shortcuts pointing to a stable file across
   * Re-apply/restarts while still changing both filename and AppUserModelID whenever the icon changes.
   * Old .ico files are cleaned up only AFTER Windows switches to the new icon.
   */
  private writeVersionedActiveIcon(icoBytes: Uint8Array, specHash: string): string {
    const dir = this.ensurePluginDir();
    const contentHash = createHash("sha256").update(icoBytes).digest("hex").slice(0, 8);
    const filename = `${HASHED_ICON_PREFIX}${contentHash}.ico`;
    const targetPath = path.join(dir, filename);

    let needsWrite = true;
    if (fs.existsSync(targetPath)) {
      try {
        const existing = fs.readFileSync(targetPath);
        if (existing.byteLength === icoBytes.byteLength && existing.equals(icoBytes)) {
          needsWrite = false;
        }
      } catch {
        needsWrite = true;
      }
    }

    if (needsWrite) {
      fs.writeFileSync(targetPath, icoBytes);
    }

    this.settings.activeIconFilename = filename;
    this.settings.activeIconSpecHash = specHash;
    return targetPath;
  }

  getVaultIdentity(): VaultIdentity {
    const vaultName = this.app.vault.getName();
    const basePath = this.getVaultBasePath() || vaultName;
    const execPath = typeof process !== "undefined" ? process.execPath : "";
    const cacheSuffix = buildIconCacheSuffix(
      this.settings.activeIconFilename,
      this.usesPureObsidianIcon(),
      this.settings.appIdRevision,
    );
    return buildVaultIdentity(
      vaultName,
      basePath,
      execPath,
      this.settings.displayNameOverride,
      isWindowsPlatform(),
      cacheSuffix,
    );
  }

  private computeIconSpecHash(): string {
    const plan = this.getEffectiveIconPlan();
    const badge = this.getEffectiveBadgeParams();
    const payload = JSON.stringify({
      kind: plan.kind,
      layout: plan.kind === "obsidian-default" || plan.kind === "obsidian-tinted" ? "full" : plan.layout,
      obsidianHueRotate: this.settings.iconMode === "obsidian-default"
        ? normalizeHueRotate(this.settings.obsidianHueRotate)
        : 0,
      badgeText: badge.text,
      badgeBg: badge.bg,
      badgeFg: badge.fg,
      badgeShape: this.settings.badgeShape,
      customImageFit: this.settings.customImageFit,
      customIconSourceName: this.settings.customIconSourceName,
      customIconVersion: this.settings.customIconVersion,
    });
    return createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 12);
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
    if (normalizeHueRotate(this.settings.obsidianHueRotate) !== 0) {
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
    | { kind: "obsidian-tinted"; hueRotateDeg: number }
    | { kind: "custom-image"; layout: "full" | "corner-overlay" }
    | { kind: "auto-badge"; layout: "full" | "corner-overlay" } {
    if (this.settings.iconMode === "obsidian-default") {
      const hue = normalizeHueRotate(this.settings.obsidianHueRotate);
      if (this.settings.obsidianOverlay === "custom-image" && this.hasCustomIconStored()) {
        return { kind: "custom-image", layout: "corner-overlay" };
      }
      if (this.settings.obsidianOverlay === "auto-badge") {
        return { kind: "auto-badge", layout: "corner-overlay" };
      }
      if (hue !== 0) {
        return { kind: "obsidian-tinted", hueRotateDeg: hue };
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

  private async getObsidianBaseIconPng(needsBase: boolean): Promise<Uint8Array | null> {
    if (!needsBase) {
      return null;
    }
    const execPath = typeof process !== "undefined" ? process.execPath : "";
    return extractExecutableIconPng(execPath);
  }

  private async ensureActiveIconFile(forceRegenerate: boolean): Promise<string | undefined> {
    const plan = this.getEffectiveIconPlan();
    if (plan.kind === "obsidian-default") {
      if (this.settings.activeIconFilename || this.settings.activeIconSpecHash) {
        this.settings.activeIconFilename = "";
        this.settings.activeIconSpecHash = "";
        await this.saveSettings();
      }
      return undefined;
    }

    const specHash = this.computeIconSpecHash();
    const prevFilename = this.settings.activeIconFilename || "<none>";
    const currentPath = this.getActiveIconPath();
    const hasCurrentHashed =
      Boolean(this.settings.activeIconFilename) &&
      Boolean(currentPath) &&
      fs.existsSync(currentPath);
    const specMatches =
      Boolean(this.settings.activeIconSpecHash) &&
      this.settings.activeIconSpecHash === specHash;
    const needsRebuild = forceRegenerate || !hasCurrentHashed || !specMatches;
    const rebuildReasons: string[] = [];
    if (forceRegenerate) rebuildReasons.push("forced");
    if (!hasCurrentHashed) rebuildReasons.push("file-missing");
    if (!specMatches) rebuildReasons.push("spec-mismatch");
    const reasonTag = rebuildReasons.join("+") || "unknown";
    const baseHue = this.settings.iconMode === "obsidian-default"
      ? normalizeHueRotate(this.settings.obsidianHueRotate)
      : 0;

    const commitWrittenIcon = async (icoBytes: Uint8Array): Promise<string> => {
      const written = this.writeVersionedActiveIcon(icoBytes, specHash);
      const nextFilename = path.basename(written);
      this.recordDiagEvent(
        "icon-rebuilt",
        `reason=${reasonTag} plan=${plan.kind} ${prevFilename}->${nextFilename} changed=${prevFilename !== nextFilename} bytes=${icoBytes.byteLength}`,
      );
      await this.saveSettings();
      return written;
    };

    if (plan.kind === "obsidian-tinted") {
      if (needsRebuild) {
        const basePng = await this.getObsidianBaseIconPng(true);
        const icoBytes = await generateTintedObsidianIco(
          basePng,
          plan.hueRotateDeg,
          STANDARD_ICO_SIZES,
        );
        return commitWrittenIcon(icoBytes);
      }
      return fs.existsSync(currentPath) ? currentPath : undefined;
    }

    if (plan.kind === "custom-image") {
      const sourcePath = this.getCustomSourcePath();
      const icoBackupPath = this.getCustomIcoBackupPath();

      if (sourcePath && fs.existsSync(sourcePath) && needsRebuild) {
        const raw = fs.readFileSync(sourcePath);
        const blob = new Blob([raw]);
        const basePng = await this.getObsidianBaseIconPng(plan.layout === "corner-overlay");
        const icoBytes = await imageBlobToIco(
          blob,
          this.settings.customImageFit,
          STANDARD_ICO_SIZES,
          plan.layout,
          basePng,
          baseHue,
        );
        return commitWrittenIcon(icoBytes);
      }

      if (icoBackupPath && fs.existsSync(icoBackupPath) && needsRebuild) {
        const raw = fs.readFileSync(icoBackupPath);
        const rawIco = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        let finalIco: Uint8Array = rawIco;
        if (plan.layout === "corner-overlay") {
          const blob = icoBufferToImageBlob(rawIco);
          if (blob) {
            const basePng = await this.getObsidianBaseIconPng(true);
            finalIco = await imageBlobToIco(
              blob,
              this.settings.customImageFit,
              STANDARD_ICO_SIZES,
              "corner-overlay",
              basePng,
              baseHue,
            );
          }
        }
        return commitWrittenIcon(finalIco);
      }

      if (!this.hasCustomIconStored()) {
        // Full custom-image mode with no image uploaded yet: fall back to generating a clean auto-badge
      } else if (hasCurrentHashed) {
        return currentPath;
      }
    }

    if (needsRebuild) {
      const { text, bg, fg } = this.getEffectiveBadgeParams();
      const basePng = await this.getObsidianBaseIconPng(plan.layout === "corner-overlay");
      const icoBytes = await generateBadgeIco(
        text,
        bg,
        fg,
        this.settings.badgeShape,
        STANDARD_ICO_SIZES,
        plan.layout,
        basePng,
        baseHue,
      );
      return commitWrittenIcon(icoBytes);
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
    const baseHue = useCornerOverlay ? normalizeHueRotate(this.settings.obsidianHueRotate) : 0;
    const basePng = await this.getObsidianBaseIconPng(useCornerOverlay);

    let finalIco: Uint8Array;
    if (lowerName.endsWith(".ico")) {
      if (!isValidIcoBuffer(rawBuf)) {
        throw new Error(this.t().errInvalidIco);
      }
      fs.writeFileSync(icoBackupPath, rawBuf);
      this.removeFileQuietly(sourcePath);
      finalIco = rawBuf;
      if (useCornerOverlay) {
        const blob = icoBufferToImageBlob(rawBuf);
        if (blob) {
          finalIco = await imageBlobToIco(
            blob,
            this.settings.customImageFit,
            STANDARD_ICO_SIZES,
            "corner-overlay",
            basePng,
            baseHue,
          );
        }
      }
    } else {
      finalIco = await imageBlobToIco(
        file,
        this.settings.customImageFit,
        STANDARD_ICO_SIZES,
        layout,
        basePng,
        baseHue,
      );
      fs.writeFileSync(sourcePath, rawBuf);
      this.removeFileQuietly(icoBackupPath);
    }

    if (useCornerOverlay) {
      this.settings.obsidianOverlay = "custom-image";
    } else {
      this.settings.iconMode = "custom-image";
    }
    this.settings.customIconSourceName = path.basename(file.name);
    this.settings.customIconVersion = Date.now();
    const specHash = this.computeIconSpecHash();
    this.writeVersionedActiveIcon(finalIco, specHash);

    await this.saveSettings();
    await this.refreshTaskbar({
      regenerateIcon: false,
      notify: true,
      forceTaskbarRefresh: true,
      trigger: "import-icon",
    });
  }

  /**
   * Removes the stored custom image and restores the fallback icon for the current mode.
   */
  async clearCustomIcon(): Promise<void> {
    this.removeFileQuietly(this.getCustomSourcePath());
    this.removeFileQuietly(this.getCustomIcoBackupPath());
    this.settings.customIconSourceName = "";
    this.settings.customIconVersion = 0;
    if (this.settings.iconMode === "obsidian-default") {
      this.settings.obsidianOverlay = "none";
    } else {
      this.settings.iconMode = "auto-badge";
    }
    this.settings.activeIconFilename = "";
    this.settings.activeIconSpecHash = "";
    await this.saveSettings();
    await this.refreshTaskbar({
      regenerateIcon: true,
      notify: true,
      forceTaskbarRefresh: true,
    });
  }

  promptAndImportIconFile(onComplete?: () => void, targetDoc?: Document): void {
    const doc = targetDoc ?? activeDocument;
    const input = doc.createElement("input");
    input.type = "file";
    input.accept = ".ico,.png,.jpg,.jpeg,.webp,.svg,image/*";
    input.className = "tv-hidden-file-input";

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
      if (Date.now() - this.applyingStartedAt < APPLY_WATCHDOG_MS) {
        const prev = this.pendingRefresh;
        this.pendingRefresh = {
          regenerateIcon: Boolean(prev?.regenerateIcon || options?.regenerateIcon),
          notify: Boolean(prev?.notify || options?.notify),
          forceTaskbarRefresh: Boolean(prev?.forceTaskbarRefresh || options?.forceTaskbarRefresh),
          trigger: options?.trigger ?? prev?.trigger,
        };
        return;
      }
      // Recover if a previous OS/Canvas call ever hung past the watchdog window
      this.isApplying = false;
    }

    this.isApplying = true;
    const startedAt = Date.now();
    this.applyingStartedAt = startedAt;
    this.refreshCount += 1;
    this.lastTrigger = options?.trigger ?? "refresh";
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

      // Only delete superseded .ico files AFTER Windows has switched to the active icon
      const keepFilename = iconPath ? path.basename(iconPath) : "";
      this.cleanupOldVersionedIcons(keepFilename);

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

      if (firstError) {
        this.recordDiagEvent("apply-error", `trigger=${this.lastTrigger} err=${firstError}`);
      }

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
      this.recordDiagEvent("error", `trigger=${this.lastTrigger} err=${msg}`);
      if (options?.notify) {
        new Notice(this.t().noticeError(msg));
      }
    } finally {
      this.lastRefreshDurationMs = Date.now() - startedAt;
      this.isApplying = false;
      this.applyingStartedAt = 0;
      const queued = this.pendingRefresh;
      this.pendingRefresh = null;
      if (queued) {
        await this.refreshTaskbar(queued);
      }
    }
  }

  /**
   * Bumps the vault's AppUserModelID revision so Windows 11 Explorer allocates a fresh
   * taskbar icon cache slot when the previous slot has been poisoned with a blank icon.
   */
  async resetTaskbarIconCache(notify: boolean = true): Promise<void> {
    const currentRev = Number.isFinite(this.settings.appIdRevision)
      ? Math.max(0, Math.floor(this.settings.appIdRevision))
      : 0;
    this.settings.appIdRevision = currentRev + 1;
    this.recordDiagEvent("cache-reset", `rev=${currentRev}->${this.settings.appIdRevision}`);
    await this.saveSettings();
    await this.refreshTaskbar({
      regenerateIcon: true,
      notify: false,
      forceTaskbarRefresh: true,
      trigger: "reset-cache",
    });
    if (notify) {
      if (this.applied) {
        new Notice(this.t().noticeCacheReset);
      } else if (this.lastError) {
        new Notice(this.t().noticeFailed(this.lastError));
      }
    }
  }

  async resetToDefaults(): Promise<void> {
    const keepLanguage = this.settings.language;
    const nextRevision =
      (Number.isFinite(this.settings.appIdRevision)
        ? Math.max(0, Math.floor(this.settings.appIdRevision))
        : 0) + 1;
    this.removeFileQuietly(this.getCustomSourcePath());
    this.removeFileQuietly(this.getCustomIcoBackupPath());
    this.settings = {
      ...DEFAULT_SETTINGS,
      language: keepLanguage,
      appIdRevision: nextRevision,
    };
    await this.saveSettings();
    await this.refreshTaskbar({
      regenerateIcon: true,
      notify: true,
      forceTaskbarRefresh: true,
      trigger: "reset-defaults",
    });
  }

  getDiagnostics(): TaskbarDiagnostics {
    const identity = this.getVaultIdentity();
    const plan = this.getEffectiveIconPlan();
    const pureDefault = this.usesPureObsidianIcon();
    const execPath = typeof process !== "undefined" ? process.execPath : "";
    const execExists = Boolean(execPath && fs.existsSync(execPath));

    let iconFileLabel = "<obsidian-exe>";
    let iconExists = execExists;
    let iconValidIco: boolean | null = null;
    let iconSizeBytes = 0;
    let iconFrameSummary = "";
    let iconNativeImage = "n/a";
    const activeIconPath = pureDefault ? "" : this.getActiveIconPath();

    if (!pureDefault) {
      iconFileLabel = activeIconPath ? path.basename(activeIconPath) : "<none>";
      iconExists = Boolean(activeIconPath && fs.existsSync(activeIconPath));
      iconNativeImage = activeIconPath ? probeNativeImage(activeIconPath) : "missing";
      if (iconExists && activeIconPath) {
        try {
          const buf = fs.readFileSync(activeIconPath);
          iconSizeBytes = buf.byteLength;
          const info = inspectIcoBuffer(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
          iconValidIco = info.valid;
          if (info.valid && info.sizes.length > 0) {
            const minDim = info.sizes[0];
            const maxDim = info.sizes[info.sizes.length - 1];
            const dimLabel = minDim === maxDim ? `${minDim}px` : `${minDim}..${maxDim}px`;
            const encLabel =
              info.bmpFrames > 0
                ? `, png=${info.pngFrames}, bmp=${info.bmpFrames}`
                : `, png=${info.pngFrames}`;
            iconFrameSummary = `${info.frameCount} (${dimLabel}${encLabel})`;
          }
        } catch {
          iconValidIco = false;
        }
      }
    }

    const vaultBasePath = this.getVaultBasePath();
    const pluginDirPath = this.getPluginDirPath();
    const syncSignals = detectSyncSignals(vaultBasePath, this.app.vault.configDir);
    const pluginDirFiles = inspectPluginDirFiles(pluginDirPath, activeIconPath);
    const pinnedShortcuts = isWindowsPlatform()
      ? inspectPinnedShortcuts({
          expectedAppId: identity.appId,
          expectedHash8: identity.hash8,
          vaultName: this.app.vault.getName(),
          pluginDir: pluginDirPath,
          activeIconPath,
        })
      : undefined;
    const winIconCache = isWindowsPlatform() ? inspectWindowsIconCache() : undefined;
    const obsidianVaults = inspectObsidianVaultsRegistry(identity.slug);
    const recentEvents = readDiagnosticHistory(pluginDirPath);
    const deepProbe: WindowsDeepProbeResult | undefined =
      this.lastDeepProbe ??
      (isWindowsPlatform()
        ? {
            status: this.deepProbeInFlight ? "running" : "not-run",
            probedAt: "",
            durationMs: 0,
            iconAttrs: "",
            iconLinkType: "",
            taskbarGlom: "",
            explorerStartedAt: "",
            taskbarMods: [],
            hwndProbeStatus: "unavailable",
            liveWindows: [],
          }
        : undefined);

    const computedSpecHash = pureDefault ? "" : this.computeIconSpecHash();
    const savedSpecHash = this.settings.activeIconSpecHash || "";
    const iconSpecInSync = pureDefault
      ? !savedSpecHash
      : Boolean(savedSpecHash && savedSpecHash === computedSpecHash);

    const badge = this.getEffectiveBadgeParams();
    const trimmedConfiguredBadge = this.settings.badgeText.trim();
    const customExt = this.settings.customIconSourceName
      ? path.extname(this.settings.customIconSourceName).toLowerCase() || "<no-ext>"
      : "none";

    const versions = typeof process !== "undefined" ? process.versions : undefined;
    const platform = typeof process !== "undefined" ? process.platform : "unknown";
    const arch = typeof process !== "undefined" ? process.arch : "unknown";
    let osRelease = "unknown";
    let osVersion = "";
    try {
      osRelease = os.release();
    } catch {
      osRelease = "unknown";
    }
    try {
      if (typeof os.version === "function") {
        osVersion = os.version();
      }
    } catch {
      osVersion = "";
    }

    const osDisplay = formatOsSummary(platform, osVersion, osRelease);
    const dpr =
      typeof window !== "undefined" &&
      typeof window.devicePixelRatio === "number" &&
      Number.isFinite(window.devicePixelRatio) &&
      window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1;
    const dpiScalePercent = Math.round(dpr * 100);
    const bridgeInfo = getLastWin32BridgeInfo();
    const detectedWindowCount = this.getTargetWindows(this.settings.applyToPopouts).length;

    return {
      pluginVersion: this.getPluginVersion(),
      minAppVersion: this.getMinAppVersion(),
      obsidianVersion: typeof apiVersion === "string" && apiVersion ? apiVersion : "unknown",
      electronVersion: versions?.electron ?? "unknown",
      chromiumVersion: versions?.chrome ?? "unknown",
      platform,
      arch,
      osRelease,
      osVersion,
      osDisplay,
      dpiScalePercent,
      supported: isWindowsPlatform(),
      enabled: this.settings.enabled,
      applied: this.applied,
      applyToPopouts: this.settings.applyToPopouts,
      appliedWindowCount: this.appliedWindowCount,
      detectedWindowCount,
      windowHandleSource: bridgeInfo.windowHandleSource,
      hasSetIcon: bridgeInfo.hasSetIcon,
      lastApplyMode: bridgeInfo.lastApplyMode,
      appIdRedacted: redactAppIdForDiagnostics(identity.appId, identity.hash8),
      appIdLength: identity.appId.length,
      appIdRevision: Number.isFinite(this.settings.appIdRevision)
        ? Math.max(0, Math.floor(this.settings.appIdRevision))
        : 0,
      displayNameMode: this.settings.displayNameOverride.trim() ? "custom" : "default",
      relaunchExecExists: execExists,
      relaunchCommandValid:
        identity.relaunchCommand.includes("obsidian://open?vault=") && execExists,
      vaultPathTraits: describeVaultPathTraits(this.getVaultBasePath()),
      iconMode: this.settings.iconMode,
      obsidianOverlay: this.settings.obsidianOverlay,
      obsidianHueRotate: normalizeHueRotate(this.settings.obsidianHueRotate),
      iconPlanKind: plan.kind,
      iconFileLabel,
      iconExists,
      iconValidIco,
      iconSizeBytes,
      iconFrameSummary,
      iconNativeImage,
      iconSpecInSync,
      savedSpecHash,
      computedSpecHash,
      badgeTextSource: trimmedConfiguredBadge ? "custom" : "auto",
      badgeConfiguredLen: Array.from(trimmedConfiguredBadge).length,
      badgeEffectiveLen: Array.from(badge.text).length,
      badgeShape: this.settings.badgeShape,
      badgeBgColor: badge.bg,
      badgeFgColor: badge.fg,
      customIconExt: customExt,
      customImageFit: this.settings.customImageFit,
      baseIconSource: getLastBaseIconExtractSource(),
      refreshCount: this.refreshCount,
      lastTrigger: this.lastTrigger,
      isApplying: this.isApplying,
      hasPendingRefresh: this.pendingRefresh !== null,
      lastRefreshDurationMs: this.lastRefreshDurationMs,
      lastAppliedAt: this.lastAppliedAt,
      lastError: redactSensitivePaths(this.lastError),
      syncSignals,
      pluginDirFiles,
      pinnedShortcuts,
      winIconCache,
      obsidianVaults,
      recentEvents,
      deepProbe,
    };
  }
}
