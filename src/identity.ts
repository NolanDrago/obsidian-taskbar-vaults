import { createHash } from "node:crypto";
import { BADGE_COLOR_PRESETS, type BadgeColorPreset, type VaultIdentity } from "./types.ts";

const APP_ID_PREFIX = "obsidian.vault.";
const MAX_SLUG_LENGTH = 32;
const MAX_APP_ID_LENGTH = 128;

export function normalizeVaultPath(
  basePath: string,
  isWindows: boolean = process.platform === "win32",
): string {
  let normalized = basePath.trim();
  if (isWindows) {
    normalized = normalized.replace(/\//g, "\\");
    // Strip trailing backslashes except drive root like "C:\"
    normalized = normalized.replace(/\\+$/, "");
    if (/^[a-zA-Z]:$/.test(normalized)) {
      normalized += "\\";
    }
    normalized = normalized.toLowerCase();
  } else {
    normalized = normalized.replace(/\/+$/, "");
    if (normalized === "" && basePath.trim().startsWith("/")) {
      normalized = "/";
    }
  }
  return normalized;
}

export function hashPath8(normalizedPath: string): string {
  return createHash("sha256").update(normalizedPath, "utf8").digest("hex").slice(0, 8);
}

export function buildAsciiSlug(vaultName: string): string {
  const cleaned = vaultName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "");
  return cleaned.length > 0 ? cleaned : "v";
}

export function escapeWindowsQuotedArg(value: string): string {
  const stripped = value.replace(/[\r\n\0]+/g, "");
  // Windows CommandLineToArgvW escaping rules inside double quotes
  return stripped.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
}

export function sanitizeDisplayName(name: string, fallback: string): string {
  const cleaned = name.replace(/[\r\n\0]+/g, " ").trim();
  if (cleaned.length > 0) {
    return cleaned;
  }
  const fb = fallback.replace(/[\r\n\0]+/g, " ").trim();
  return fb.length > 0 ? fb : "Obsidian Vault";
}

export function buildRelaunchCommand(execPath: string, vaultName: string): string {
  const safeExec = escapeWindowsQuotedArg(execPath.trim());
  const encodedVault = encodeURIComponent(vaultName);
  const uri = `obsidian://open?vault=${encodedVault}`;
  return `"${safeExec}" "${uri}"`;
}

export function buildIconCacheSuffix(
  activeIconFilename: string,
  usesPureDefault: boolean,
  revision: number = 0,
): string {
  const parts: string[] = [];

  if (usesPureDefault) {
    parts.push("def");
  } else {
    const trimmed = activeIconFilename.trim();
    const match = trimmed.match(/^vault-icon-([0-9a-z]+(?:-[0-9a-z]+)?)\.ico$/i);
    if (match) {
      parts.push(`i${match[1].toLowerCase()}`);
    }
  }

  const rev = Number.isFinite(revision) ? Math.floor(revision) : 0;
  if (rev > 0) {
    parts.push(`r${rev}`);
  }

  return parts.join(".");
}

export function buildVaultIdentity(
  vaultName: string,
  basePath: string,
  execPath: string,
  displayNameOverride?: string,
  isWindows: boolean = process.platform === "win32",
  cacheSuffix?: string,
): VaultIdentity {
  const normalizedPath = normalizeVaultPath(basePath, isWindows);
  const hash8 = hashPath8(normalizedPath);
  const slug = buildAsciiSlug(vaultName);
  const cleanSuffix = (cacheSuffix ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "")
    .replace(/^\.+|\.+$/g, "");
  const baseAppId = `${APP_ID_PREFIX}${slug}-${hash8}`;
  const appId = (cleanSuffix ? `${baseAppId}.${cleanSuffix}` : baseAppId).slice(0, MAX_APP_ID_LENGTH);
  const relaunchDisplayName = sanitizeDisplayName(displayNameOverride ?? "", vaultName);
  const relaunchCommand = buildRelaunchCommand(execPath, vaultName);

  return {
    appId,
    relaunchDisplayName,
    relaunchCommand,
    hash8,
    slug,
  };
}

function splitGraphemes(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const IntlWithSeg = Intl as unknown as {
    Segmenter?: new (
      locales?: string,
      options?: { granularity: "grapheme" },
    ) => { segment(input: string): Iterable<{ segment: string }> };
  };
  if (typeof IntlWithSeg.Segmenter === "function") {
    const seg = new IntlWithSeg.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(seg.segment(trimmed), (s) => s.segment);
  }
  return Array.from(trimmed);
}

export function deriveDefaultBadgeText(vaultName: string): string {
  const trimmed = vaultName.trim();
  if (!trimmed) return "V";

  const graphemes = splitGraphemes(trimmed);
  if (graphemes.length === 0) return "V";

  const first = graphemes[0];
  // Non-ASCII (CJK, emoji, etc.): 1 grapheme reads cleanest at taskbar sizes
  if (Array.from(first).some((ch) => (ch.codePointAt(0) ?? 0) > 0x7f)) {
    return first;
  }

  // Multi-word ASCII name -> take first character of first two alphanumeric words
  const words = trimmed
    .split(/[\s\-_./]+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ""))
    .filter((w) => w.length > 0);

  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return first.toUpperCase();
}

export function deriveDefaultBadgeColor(hash8: string): BadgeColorPreset {
  const numeric = Number.parseInt(hash8.slice(0, 4), 16);
  const index = Number.isFinite(numeric) ? numeric % BADGE_COLOR_PRESETS.length : 0;
  return BADGE_COLOR_PRESETS[index];
}
