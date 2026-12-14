import { createHash } from "node:crypto";
import {
  BADGE_COLOR_PRESETS,
  type BadgeColorPreset,
  type TaskbarDiagnostics,
  type VaultIdentity,
} from "./types.ts";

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

/**
 * Strips Windows / POSIX absolute paths and vault URIs from error strings so copied
 * diagnostics never expose local usernames, directory trees, or private vault names.
 */
export function redactSensitivePaths(input: string): string {
  if (!input) return "";
  return input
    .replace(/obsidian:\/\/open\?vault=[^\s"')]+/gi, "obsidian://open?vault=<redacted>")
    .replace(/"[a-zA-Z]:\\[^"\r\n]*"/g, '"<path>"')
    .replace(/[a-zA-Z]:\\(?:[^\\/:*?"<>|\r\n]+\\)*[^\s\\/:*?"<>|\r\n]*/g, "<path>")
    .replace(/\\\\[^\s\\/:*?"<>|]+\\[^\s"')]+/g, "<unc-path>")
    .replace(/\/(?:Users|home)\/[^\s"')]+/g, "<path>");
}

/**
 * Replaces the human-readable vault slug in an AppUserModelID with `<vault>` while
 * keeping the structural prefix, hash8, icon cache tag, and revision intact for debugging.
 */
export function redactAppIdForDiagnostics(appId: string, hash8: string): string {
  if (!appId) return "";
  const marker = `-${hash8}`;
  const idx = appId.indexOf(marker);
  if (idx >= 0 && appId.startsWith(APP_ID_PREFIX)) {
    return `${APP_ID_PREFIX}<vault>${appId.slice(idx)}`;
  }
  return `${APP_ID_PREFIX}<vault>`;
}

const WINDOWS_BUILD_TO_RELEASE: Record<number, string> = {
  19041: "2004",
  19042: "20H2",
  19043: "21H1",
  19044: "21H2",
  19045: "22H2",
  22000: "21H2",
  22621: "22H2",
  22631: "23H2",
  26100: "24H2",
  26200: "25H2",
};

/**
 * Produces a human-readable, privacy-safe OS summary (e.g. "Windows 11 Home (25H2, build 10.0.26200)")
 * so Windows 11 is clearly distinguished from Windows 10 kernel version "10.0.*".
 */
export function formatOsSummary(
  platform: string,
  osName: string,
  osRelease: string,
): string {
  const cleanName = osName.trim();
  const cleanRelease = osRelease.trim();

  if (platform === "win32") {
    const match = cleanRelease.match(/^10\.0\.(\d+)/);
    const build = match ? Number.parseInt(match[1], 10) : Number.NaN;
    const derivedName =
      cleanName ||
      (Number.isFinite(build)
        ? build >= 22000
          ? "Windows 11"
          : "Windows 10"
        : "Windows");
    const featureTag = Number.isFinite(build) ? WINDOWS_BUILD_TO_RELEASE[build] : undefined;
    if (cleanRelease) {
      return featureTag
        ? `${derivedName} (${featureTag}, build ${cleanRelease})`
        : `${derivedName} (build ${cleanRelease})`;
    }
    return derivedName;
  }

  if (cleanName && cleanRelease) {
    return `${cleanName} (${cleanRelease})`;
  }
  return cleanName || cleanRelease || platform || "unknown";
}

/**
 * Summarizes technical traits of a vault path (spaces, non-ASCII, UNC, cloud-sync folder)
 * without exposing the path itself, usernames, or folder names.
 */
export function describeVaultPathTraits(vaultPath: string): string {
  const trimmed = vaultPath.trim();
  if (!trimmed) return "unavailable";

  const traits: string[] = [];
  const isUnc = trimmed.startsWith("\\\\") || trimmed.startsWith("//");
  traits.push(isUnc ? "unc" : "local");

  const hasNonAscii = Array.from(trimmed).some((ch) => (ch.codePointAt(0) ?? 0) > 0x7f);
  traits.push(hasNonAscii ? "non-ascii" : "ascii");
  traits.push(trimmed.includes(" ") ? "spaces" : "no-spaces");

  const lower = trimmed.toLowerCase();
  if (lower.includes("onedrive")) {
    traits.push("onedrive");
  } else if (lower.includes("dropbox")) {
    traits.push("dropbox");
  } else if (lower.includes("icloud") || lower.includes("mobile documents")) {
    traits.push("icloud");
  } else if (lower.includes("google drive") || lower.includes("googledrive")) {
    traits.push("gdrive");
  }

  traits.push(`len=${trimmed.length}`);
  return traits.join(", ");
}

function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${bytes}B`;
}

function formatCompactTimestamp(iso: string): string {
  if (!iso) return "none";
  // "2026-12-12T08:11:22.123Z" -> "2026-12-12 08:11:22Z"
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/);
  return match ? `${match[1]} ${match[2]}Z` : iso;
}

/**
 * Formats a privacy-safe, high-signal diagnostic report suitable for pasting directly
 * into public GitHub issues.
 */
export function formatDiagnosticsReport(diag: TaskbarDiagnostics): string {
  const iconModeSummary =
    diag.iconMode === "obsidian-default"
      ? `obsidian-default (overlay=${diag.obsidianOverlay}, hue=${diag.obsidianHueRotate}deg)`
      : diag.iconMode === "custom-image"
        ? `custom-image (fit=${diag.customImageFit}, sourceExt=${diag.customIconExt})`
        : "auto-badge (full)";

  const icoParts: string[] = [`exists=${diag.iconExists}`];
  if (diag.iconValidIco !== null) {
    icoParts.push(`validIco=${diag.iconValidIco}`, `bytes=${diag.iconSizeBytes}`);
    if (diag.iconFrameSummary) {
      icoParts.push(`frames=${diag.iconFrameSummary}`);
    }
  }
  if (diag.iconNativeImage) {
    icoParts.push(`nativeImg=${diag.iconNativeImage}`);
  }
  if (diag.pluginDirFiles && diag.pluginDirFiles.iconPathLen > 0) {
    icoParts.push(`pathLen=${diag.pluginDirFiles.iconPathLen}`);
    if (diag.pluginDirFiles.iconRealpathDiffers) {
      icoParts.push("realpathDiffers=true");
    }
  }
  const icoMeta = icoParts.join(", ");

  const osSummary =
    diag.osDisplay || formatOsSummary(diag.platform, diag.osVersion, diag.osRelease);

  const lines = [
    `Plugin:        v${diag.pluginVersion} (minApp ${diag.minAppVersion})`,
    `OS:            ${osSummary} · ${diag.platform}/${diag.arch} · supported=${diag.supported}`,
    `App Runtime:   Obsidian ${diag.obsidianVersion} · Electron ${diag.electronVersion} · Chrome ${diag.chromiumVersion}`,
    `Display/Win32: scale=${diag.dpiScalePercent}% · handle=${diag.windowHandleSource} · setIcon=${diag.hasSetIcon} · applyMode=${diag.lastApplyMode}`,
    `Taskbar State: enabled=${diag.enabled} · applied=${diag.applied} · windows=${diag.appliedWindowCount}/${diag.detectedWindowCount} · popouts=${diag.applyToPopouts}`,
    `AppID Pattern: ${diag.appIdRedacted} (len=${diag.appIdLength}, rev=${diag.appIdRevision})`,
    `Relaunch:      execExists=${diag.relaunchExecExists} · commandValid=${diag.relaunchCommandValid} · displayName=${diag.displayNameMode}`,
    `Vault Path:    ${diag.vaultPathTraits}`,
    `Sync Signals:  ${diag.syncSignals && diag.syncSignals.length > 0 ? diag.syncSignals.join(", ") : "none"}`,
    `Icon Config:   ${iconModeSummary} · plan=${diag.iconPlanKind}`,
    `Icon File:     ${diag.iconFileLabel} (${icoMeta})`,
    `Icon Sync:     inSync=${diag.iconSpecInSync} (saved=${diag.savedSpecHash || "none"}, computed=${diag.computedSpecHash || "none"})`,
    `Badge State:   source=${diag.badgeTextSource} · configuredLen=${diag.badgeConfiguredLen} · effectiveLen=${diag.badgeEffectiveLen} · shape=${diag.badgeShape} · bg=${diag.badgeBgColor} · fg=${diag.badgeFgColor}`,
    `Base Icon:     extractSource=${diag.baseIconSource}`,
    `Refresh Queue: runs=${diag.refreshCount} · lastTrigger=${diag.lastTrigger || "none"} · busy=${diag.isApplying} · queued=${diag.hasPendingRefresh} · lastDuration=${diag.lastRefreshDurationMs}ms`,
    `Last Applied:  ${diag.lastAppliedAt || "never"}`,
    `Last Error:    ${diag.lastError || "none"}`,
  ];

  if (diag.pluginDirFiles) {
    const icoList =
      diag.pluginDirFiles.icoFiles.length > 0
        ? diag.pluginDirFiles.icoFiles
            .map((f) => `${f.name} (${formatCompactBytes(f.bytes)}, ${formatCompactTimestamp(f.mtimeIso)})`)
            .join("; ")
        : "none";
    lines.push(
      `Plugin Dir:    iconMtime=${formatCompactTimestamp(diag.pluginDirFiles.iconMtimeIso)} · dataJsonMtime=${formatCompactTimestamp(diag.pluginDirFiles.dataJsonMtimeIso)} · icoFiles=[${icoList}]`,
    );
  }

  if (diag.obsidianVaults?.available) {
    lines.push(
      `Vault Reg:     total=${diag.obsidianVaults.totalVaults} · open=${diag.obsidianVaults.openVaults} · sameSlug=${diag.obsidianVaults.sameSlugCount}`,
    );
  }

  if (diag.winIconCache?.available) {
    lines.push(
      `Win IconCache: dbs=${diag.winIconCache.dbCount} (${formatCompactBytes(diag.winIconCache.totalBytes)}) · newest=${formatCompactTimestamp(diag.winIconCache.newestMtimeIso)} · oldest=${formatCompactTimestamp(diag.winIconCache.oldestMtimeIso)}`,
    );
  }

  if (diag.pinnedShortcuts) {
    const ps = diag.pinnedShortcuts;
    if (!ps.scanned) {
      lines.push(`Pinned .lnk:   not-scanned${ps.scanError ? ` (${ps.scanError})` : ""}`);
    } else {
      lines.push(
        `Pinned .lnk:   matched=${ps.matchedVaultLinks.length} · totalVaultLinks=${ps.totalVaultLinks} · totalObsidianLinks=${ps.totalObsidianLinks}`,
      );
      for (const lnk of ps.matchedVaultLinks) {
        const extraRelaunch = lnk.relaunchIconFile ? ` · relaunchIcon=${lnk.relaunchIconFile}` : "";
        lines.push(
          `  - [${lnk.source}] appId=${lnk.appIdRedacted} (${lnk.appIdMatch}) · icon=${lnk.iconFile}[${lnk.iconIndex}] (exists=${String(lnk.iconExists)}, inPluginDir=${lnk.iconInPluginDir}, matchesActive=${lnk.matchesActiveIcon}, len=${lnk.iconPathLen})${extraRelaunch} · mtime=${formatCompactTimestamp(lnk.mtimeIso)}`,
        );
      }
    }
  }

  if (diag.deepProbe) {
    const dp = diag.deepProbe;
    if (dp.status === "ok") {
      const mods = dp.taskbarMods.length > 0 ? dp.taskbarMods.join(",") : "none";
      lines.push(
        `Win DeepProbe: ok (${dp.durationMs}ms) · iconAttrs=${dp.iconAttrs} · linkType=${dp.iconLinkType} · glom=(${dp.taskbarGlom}) · mods=${mods} · explorerStart=${formatCompactTimestamp(dp.explorerStartedAt)}`,
      );
      if (dp.hwndProbeStatus !== "ok") {
        lines.push(
          `Live HWNDs:    ${dp.hwndProbeStatus}${dp.hwndProbeError ? ` (${dp.hwndProbeError})` : ""}`,
        );
      } else {
        lines.push(`Live HWNDs:    count=${dp.liveWindows.length}`);
        for (const w of dp.liveWindows) {
          lines.push(
            `  - [${w.isCurrentPid ? "this-pid" : "other-pid"}] props=${w.propCount} · appId=${w.appIdRedacted} (${w.appIdMatch}) · relaunchIcon=${w.relaunchIconFile} (matchesActive=${w.relaunchIconMatchesActive}) · cmd=${w.hasRelaunchCmd} · name=${w.hasDisplayName} · hIconS=${w.hIconSmall} · hIconB=${w.hIconBig}`,
          );
        }
      }
    } else if (dp.status === "error") {
      lines.push(`Win DeepProbe: error (${dp.durationMs}ms) · ${dp.error || "unknown"}`);
    } else {
      lines.push(`Win DeepProbe: ${dp.status}`);
    }
  }

  if (diag.recentEvents && diag.recentEvents.length > 0) {
    lines.push(`Recent Events: (${diag.recentEvents.length} persisted)`);
    for (const ev of diag.recentEvents) {
      const meta = [ev.ver ? `v${ev.ver}` : "", ev.obs ? `obs=${ev.obs}` : "", ev.osBuild ? `win=${ev.osBuild}` : ""]
        .filter(Boolean)
        .join(" ");
      lines.push(
        `  - ${formatCompactTimestamp(ev.ts)} [${ev.event}]${meta ? ` (${meta})` : ""}${ev.detail ? ` ${ev.detail}` : ""}`,
      );
    }
  }

  return lines.join("\n");
}
