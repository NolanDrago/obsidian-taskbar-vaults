export type IconMode = "auto-badge" | "custom-image" | "obsidian-default";
export type IconLayout = "full" | "corner-overlay";
export type ObsidianOverlayMode = "none" | "custom-image" | "auto-badge";
export type BadgeShape = "rounded" | "circle";
export type ImageFitMode = "contain" | "cover";
export type LanguageSetting = "auto" | "en" | "zh-Hans" | "zh-Hant";
export type ResolvedLocale = "en" | "zh-Hans" | "zh-Hant";
export type BaseIconExtractSource = "pe-rsrc" | "electron-native" | "none" | "untested";
export type WindowHandleSource = "electronWindow" | "@electron/remote" | "electron.remote" | "none";
export type LastApplyMode = "direct" | "bounce" | "none";

export const SETTINGS_SCHEMA_VERSION = 1;

export interface PluginSettings {
  settingsVersion: number;
  language: LanguageSetting;
  enabled: boolean;
  displayNameOverride: string;
  iconMode: IconMode;
  obsidianOverlay: ObsidianOverlayMode;
  obsidianHueRotate: number;
  badgeText: string;
  badgeBgColor: string;
  badgeFgColor: string;
  badgeShape: BadgeShape;
  customImageFit: ImageFitMode;
  customIconSourceName: string;
  customIconVersion: number;
  activeIconFilename: string;
  activeIconSpecHash: string;
  appIdRevision: number;
  applyToPopouts: boolean;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  settingsVersion: SETTINGS_SCHEMA_VERSION,
  language: "auto",
  enabled: true,
  displayNameOverride: "",
  iconMode: "auto-badge",
  obsidianOverlay: "none",
  obsidianHueRotate: 0,
  badgeText: "",
  badgeBgColor: "",
  badgeFgColor: "#ffffff",
  badgeShape: "rounded",
  customImageFit: "contain",
  customIconSourceName: "",
  customIconVersion: 0,
  activeIconFilename: "",
  activeIconSpecHash: "",
  appIdRevision: 0,
  applyToPopouts: true,
};

export interface BadgeColorPreset {
  name: string;
  bg: string;
  fg: string;
}

export const BADGE_COLOR_PRESETS: readonly BadgeColorPreset[] = [
  { name: "Violet", bg: "#6c47ff", fg: "#ffffff" },
  { name: "Cobalt", bg: "#2563eb", fg: "#ffffff" },
  { name: "Teal", bg: "#0d9488", fg: "#ffffff" },
  { name: "Emerald", bg: "#16a34a", fg: "#ffffff" },
  { name: "Amber", bg: "#d97706", fg: "#ffffff" },
  { name: "Orange", bg: "#ea580c", fg: "#ffffff" },
  { name: "Crimson", bg: "#dc2626", fg: "#ffffff" },
  { name: "Charcoal", bg: "#18181b", fg: "#ffffff" },
];

export interface VaultIdentity {
  appId: string;
  relaunchDisplayName: string;
  relaunchCommand: string;
  hash8: string;
  slug: string;
}

export interface PinnedShortcutDiag {
  source: "TaskBar" | "Implicit";
  appIdRedacted: string;
  appIdMatch:
    | "exact"
    | "stale-icon-hash"
    | "stale-rev"
    | "other-suffix"
    | "different-vault"
    | "default-obsidian"
    | "unset";
  iconFile: string;
  iconIndex: number;
  iconExists: boolean | null;
  iconInPluginDir: boolean;
  matchesActiveIcon: boolean;
  iconPathLen: number;
  relaunchIconFile: string;
  mtimeIso: string;
}

export interface PinnedShortcutsSummary {
  scanned: boolean;
  totalObsidianLinks: number;
  totalVaultLinks: number;
  matchedVaultLinks: PinnedShortcutDiag[];
  scanError?: string;
}

export interface PluginDirIcoEntry {
  name: string;
  bytes: number;
  mtimeIso: string;
}

export interface PluginDirFilesDiag {
  iconPathLen: number;
  iconRealpathDiffers: boolean;
  iconMtimeIso: string;
  dataJsonMtimeIso: string;
  icoFiles: PluginDirIcoEntry[];
}

export interface WinIconCacheDiag {
  available: boolean;
  dbCount: number;
  totalBytes: number;
  newestMtimeIso: string;
  oldestMtimeIso: string;
}

export interface ObsidianVaultsSummary {
  available: boolean;
  totalVaults: number;
  openVaults: number;
  sameSlugCount: number;
}

export interface DiagHistoryEntry {
  ts: string;
  event: string;
  ver: string;
  obs: string;
  osBuild: string;
  detail: string;
}

export interface LiveWindowProbeEntry {
  isCurrentPid: boolean;
  propCount: number;
  appIdRedacted: string;
  appIdMatch: "exact" | "same-vault-stale" | "other-vault" | "default-obsidian" | "unset" | "other";
  relaunchIconFile: string;
  relaunchIconMatchesActive: boolean;
  hasRelaunchCmd: boolean;
  hasDisplayName: boolean;
  hIconSmall: "ok" | "null" | "unknown";
  hIconBig: "ok" | "null" | "unknown";
}

export interface WindowsDeepProbeResult {
  status: "not-run" | "running" | "ok" | "error" | "unsupported";
  probedAt: string;
  durationMs: number;
  iconAttrs: string;
  iconLinkType: string;
  taskbarGlom: string;
  explorerStartedAt: string;
  taskbarMods: string[];
  hwndProbeStatus: "ok" | "unavailable" | "error";
  hwndProbeError?: string;
  liveWindows: LiveWindowProbeEntry[];
  error?: string;
}

export interface TaskbarDiagnostics {
  pluginVersion: string;
  minAppVersion: string;
  obsidianVersion: string;
  electronVersion: string;
  chromiumVersion: string;
  platform: string;
  arch: string;
  osRelease: string;
  osVersion: string;
  osDisplay: string;
  dpiScalePercent: number;
  supported: boolean;
  enabled: boolean;
  applied: boolean;
  applyToPopouts: boolean;
  appliedWindowCount: number;
  detectedWindowCount: number;
  windowHandleSource: WindowHandleSource;
  hasSetIcon: boolean;
  lastApplyMode: LastApplyMode;
  appIdRedacted: string;
  appIdLength: number;
  appIdRevision: number;
  displayNameMode: "default" | "custom";
  relaunchExecExists: boolean;
  relaunchCommandValid: boolean;
  vaultPathTraits: string;
  iconMode: IconMode;
  obsidianOverlay: ObsidianOverlayMode;
  obsidianHueRotate: number;
  iconPlanKind: "obsidian-default" | "obsidian-tinted" | "custom-image" | "auto-badge";
  iconFileLabel: string;
  iconExists: boolean;
  iconValidIco: boolean | null;
  iconSizeBytes: number;
  iconFrameSummary: string;
  iconNativeImage: string;
  iconSpecInSync: boolean;
  savedSpecHash: string;
  computedSpecHash: string;
  badgeTextSource: "custom" | "auto";
  badgeConfiguredLen: number;
  badgeEffectiveLen: number;
  badgeShape: BadgeShape;
  badgeBgColor: string;
  badgeFgColor: string;
  customIconExt: string;
  customImageFit: ImageFitMode;
  baseIconSource: BaseIconExtractSource;
  refreshCount: number;
  lastTrigger: string;
  isApplying: boolean;
  hasPendingRefresh: boolean;
  lastRefreshDurationMs: number;
  lastAppliedAt: string;
  lastError: string;
  syncSignals?: string[];
  pluginDirFiles?: PluginDirFilesDiag;
  pinnedShortcuts?: PinnedShortcutsSummary;
  winIconCache?: WinIconCacheDiag;
  obsidianVaults?: ObsidianVaultsSummary;
  recentEvents?: DiagHistoryEntry[];
  deepProbe?: WindowsDeepProbeResult;
}
