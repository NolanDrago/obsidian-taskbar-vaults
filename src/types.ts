export type IconMode = "auto-badge" | "custom-image" | "obsidian-default";
export type IconLayout = "full" | "corner-overlay";
export type ObsidianOverlayMode = "none" | "custom-image" | "auto-badge";
export type BadgeShape = "rounded" | "circle";
export type ImageFitMode = "contain" | "cover";
export type LanguageSetting = "auto" | "en" | "zh-Hans" | "zh-Hant";
export type ResolvedLocale = "en" | "zh-Hans" | "zh-Hant";

export const SETTINGS_SCHEMA_VERSION = 1;

export interface PluginSettings {
  settingsVersion: number;
  language: LanguageSetting;
  enabled: boolean;
  displayNameOverride: string;
  iconMode: IconMode;
  obsidianOverlay: ObsidianOverlayMode;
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

export interface TaskbarDiagnostics {
  pluginVersion: string;
  platform: string;
  supported: boolean;
  applied: boolean;
  appId: string;
  relaunchCommand: string;
  relaunchDisplayName: string;
  iconPath: string;
  iconExists: boolean;
  appliedWindowCount: number;
  lastAppliedAt: string;
  lastError: string;
}
