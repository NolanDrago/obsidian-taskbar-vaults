import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  buildAsciiSlug,
  normalizeVaultPath,
  redactSensitivePaths,
} from "./identity.ts";
import type {
  DiagHistoryEntry,
  LiveWindowProbeEntry,
  ObsidianVaultsSummary,
  PinnedShortcutDiag,
  PinnedShortcutsSummary,
  PluginDirFilesDiag,
  PluginDirIcoEntry,
  WinIconCacheDiag,
  WindowsDeepProbeResult,
} from "./types.ts";

const DIAG_HISTORY_FILENAME = "diag-history.json";
const MAX_DIAG_HISTORY_ENTRIES = 20;
const DEEP_PROBE_TIMEOUT_MS = 6500;

// FMTID_AppUserModel = {9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}
const FMTID_APP_USER_MODEL_BYTES = [
  0x55, 0x28, 0x4c, 0x9f,
  0x79, 0x9f,
  0x39, 0x4b,
  0xa8, 0xd0, 0xe1, 0xd4, 0x2d, 0xe1, 0xd5, 0xf3,
];

export interface ParsedLnkInfo {
  appId: string;
  iconLocation: string;
  iconIndex: number;
  envIconLocation: string;
  relaunchIconResource: string;
  relaunchCommand: string;
  argumentsText: string;
  targetHint: string;
}

/**
 * Redacts ANY Obsidian vault AppUserModelID (including other vaults) so human-readable
 * vault slugs never leak while keeping hash8, icon hash tag, and revision intact.
 */
export function redactAnyObsidianAppId(appId: string): string {
  const trimmed = appId.trim();
  if (!trimmed) return "<unset>";
  if (trimmed.toLowerCase() === "obsidian") return "obsidian";
  const match = trimmed.match(/^obsidian\.vault\.[^.\s]*-([0-9a-f]{8})((?:\.[a-z0-9-]+)*)$/i);
  if (match) {
    return `obsidian.vault.<vault>-${match[1].toLowerCase()}${match[2].toLowerCase()}`;
  }
  if (trimmed.toLowerCase().startsWith("obsidian.vault.")) {
    return "obsidian.vault.<vault>";
  }
  if (trimmed.toLowerCase().startsWith("obsidian")) {
    return "obsidian.<other>";
  }
  return "<other-app>";
}

function readNullTerminatedUtf16(buf: Uint8Array, start: number, maxBytes: number): string {
  const endLimit = Math.min(buf.byteLength, start + maxBytes);
  let end = start;
  while (end + 1 < endLimit) {
    if (buf[end] === 0 && buf[end + 1] === 0) break;
    end += 2;
  }
  if (end <= start) return "";
  return Buffer.from(buf.buffer, buf.byteOffset + start, end - start).toString("utf16le");
}

function readNullTerminatedAnsi(buf: Uint8Array, start: number, maxBytes: number): string {
  const endLimit = Math.min(buf.byteLength, start + maxBytes);
  let end = start;
  while (end < endLimit && buf[end] !== 0) {
    end += 1;
  }
  if (end <= start) return "";
  return Buffer.from(buf.buffer, buf.byteOffset + start, end - start).toString("latin1");
}

function matchesGuid(buf: Uint8Array, offset: number, guidBytes: readonly number[]): boolean {
  if (offset + 16 > buf.byteLength) return false;
  for (let i = 0; i < 16; i++) {
    if (buf[offset + i] !== guidBytes[i]) return false;
  }
  return true;
}

function parsePropertyStoreBlock(
  buf: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  out: ParsedLnkInfo,
): void {
  let cursor = start;
  while (cursor + 4 <= end) {
    const storageSize = view.getUint32(cursor, true);
    if (storageSize < 24 || cursor + storageSize > end) {
      break;
    }
    const version = view.getUint32(cursor + 4, true);
    const storageEnd = cursor + storageSize;

    // 0x53505331 == "1SPS" (Serialized Property Storage)
    if (version === 0x53505331 && matchesGuid(buf, cursor + 8, FMTID_APP_USER_MODEL_BYTES)) {
      let propCursor = cursor + 24;
      while (propCursor + 4 <= storageEnd) {
        const valSize = view.getUint32(propCursor, true);
        if (valSize < 13 || propCursor + valSize > storageEnd) {
          break;
        }
        const propId = view.getUint32(propCursor + 4, true);
        // Byte at propCursor + 8 is reserved (0x00); TypedPropertyValue starts at propCursor + 9
        const vt = view.getUint16(propCursor + 9, true);
        let strVal = "";

        if (vt === 31 && propCursor + 17 <= propCursor + valSize) {
          // VT_LPWSTR
          const charLen = view.getUint32(propCursor + 13, true);
          const byteLen = Math.min(charLen * 2, propCursor + valSize - (propCursor + 17));
          if (byteLen > 0) {
            strVal = readNullTerminatedUtf16(buf, propCursor + 17, byteLen);
          }
        } else if (vt === 30 && propCursor + 17 <= propCursor + valSize) {
          // VT_LPSTR
          const byteLen = Math.min(
            view.getUint32(propCursor + 13, true),
            propCursor + valSize - (propCursor + 17),
          );
          if (byteLen > 0) {
            strVal = readNullTerminatedAnsi(buf, propCursor + 17, byteLen);
          }
        }

        if (strVal) {
          if (propId === 5 && !out.appId) {
            out.appId = strVal;
          } else if (propId === 3 && !out.relaunchIconResource) {
            out.relaunchIconResource = strVal;
          } else if (propId === 2 && !out.relaunchCommand) {
            out.relaunchCommand = strVal;
          }
        }

        propCursor += valSize;
      }
    }

    cursor = storageEnd;
  }
}

/**
 * Pure-TS binary parser for Windows Shell Link (.lnk, MS-SHLLINK) files.
 * Extracts IconLocation, IconEnvironmentDataBlock, target hints, and AppUserModel
 * properties from PropertyStoreDataBlock without spawning any OS subprocess.
 */
export function parseWindowsLnkBuffer(buf: Uint8Array): ParsedLnkInfo | null {
  if (buf.byteLength < 76) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // HeaderSize must be 0x0000004C (76)
  if (view.getUint32(0, true) !== 0x4c) return null;

  const linkFlags = view.getUint32(0x14, true);
  const iconIndex = view.getInt32(0x38, true);

  const info: ParsedLnkInfo = {
    appId: "",
    iconLocation: "",
    iconIndex,
    envIconLocation: "",
    relaunchIconResource: "",
    relaunchCommand: "",
    argumentsText: "",
    targetHint: "",
  };

  let offset = 76;

  // 1. LinkTargetIDList
  if (linkFlags & 0x01) {
    if (offset + 2 > buf.byteLength) return info;
    const idListSize = view.getUint16(offset, true);
    offset += 2 + idListSize;
  }

  // 2. LinkInfo
  if (linkFlags & 0x02) {
    if (offset + 4 > buf.byteLength) return info;
    const linkInfoSize = view.getUint32(offset, true);
    if (linkInfoSize < 4 || offset + linkInfoSize > buf.byteLength) return info;

    if (linkInfoSize >= 28) {
      const headerSize = view.getUint32(offset + 4, true);
      const liFlags = view.getUint32(offset + 8, true);
      if (liFlags & 0x01) {
        if (headerSize >= 36 && offset + 32 <= buf.byteLength) {
          const uniOff = view.getUint32(offset + 28, true);
          if (uniOff > 0 && uniOff < linkInfoSize) {
            info.targetHint = readNullTerminatedUtf16(buf, offset + uniOff, linkInfoSize - uniOff);
          }
        }
        if (!info.targetHint) {
          const ansiOff = view.getUint32(offset + 16, true);
          if (ansiOff > 0 && ansiOff < linkInfoSize) {
            info.targetHint = readNullTerminatedAnsi(buf, offset + ansiOff, linkInfoSize - ansiOff);
          }
        }
      }
    }
    offset += linkInfoSize;
  }

  // 3. StringData (order is fixed by MS-SHLLINK spec)
  const isUnicode = Boolean(linkFlags & 0x80);
  const readCountedString = (): string => {
    if (offset + 2 > buf.byteLength) return "";
    const charCount = view.getUint16(offset, true);
    offset += 2;
    const byteLen = isUnicode ? charCount * 2 : charCount;
    if (offset + byteLen > buf.byteLength) {
      offset = buf.byteLength;
      return "";
    }
    const slice = Buffer.from(buf.buffer, buf.byteOffset + offset, byteLen);
    offset += byteLen;
    return isUnicode ? slice.toString("utf16le") : slice.toString("latin1");
  };

  if (linkFlags & 0x04) readCountedString(); // NAME_STRING
  if (linkFlags & 0x08) readCountedString(); // RELATIVE_PATH
  if (linkFlags & 0x10) readCountedString(); // WORKING_DIR
  if (linkFlags & 0x20) info.argumentsText = readCountedString(); // COMMAND_LINE_ARGUMENTS
  if (linkFlags & 0x40) info.iconLocation = readCountedString(); // ICON_LOCATION

  // 4. ExtraData blocks
  while (offset + 4 <= buf.byteLength) {
    const blockSize = view.getUint32(offset, true);
    if (blockSize < 4 || offset + blockSize > buf.byteLength) {
      break;
    }
    if (blockSize >= 8) {
      const signature = view.getUint32(offset + 4, true);
      if (signature === 0xa0000009) {
        parsePropertyStoreBlock(buf, view, offset + 8, offset + blockSize, info);
      } else if (signature === 0xa0000007 && blockSize >= 788) {
        // IconEnvironmentDataBlock
        const uni = readNullTerminatedUtf16(buf, offset + 268, 520);
        info.envIconLocation = uni || readNullTerminatedAnsi(buf, offset + 8, 260);
      } else if (signature === 0xa0000001 && blockSize >= 788 && !info.targetHint) {
        // EnvironmentVariableDataBlock
        const uni = readNullTerminatedUtf16(buf, offset + 268, 520);
        info.targetHint = uni || readNullTerminatedAnsi(buf, offset + 8, 260);
      }
    }
    offset += blockSize;
  }

  return info;
}

function expandWindowsEnvVars(rawPath: string): string {
  if (!rawPath) return "";
  return rawPath.replace(/%([^%]+)%/g, (full, varName: string) => {
    const direct = process.env[varName];
    if (direct) return direct;
    const upper = varName.toUpperCase();
    for (const [k, v] of Object.entries(process.env)) {
      if (k.toUpperCase() === upper && v) return v;
    }
    return full;
  });
}

function stripIconResourceIndex(rawResource: string): string {
  const trimmed = rawResource.trim().replace(/^"(.*)"$/, "$1");
  return trimmed.replace(/,-?\d+$/, "").trim();
}

function basenameSafe(filePath: string): string {
  if (!filePath) return "<unset>";
  const cleaned = stripIconResourceIndex(filePath);
  if (!cleaned) return "<unset>";
  const parts = cleaned.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : "<unset>";
}

/**
 * Keeps only plugin-managed icon filenames and Obsidian.exe verbatim; redacts any
 * arbitrary external filename (e.g. "01_temp_hourglass.ico" -> "<external>.ico") so
 * custom user filenames never leak into public diagnostic reports.
 */
export function redactIconFilenameForDiagnostics(filePath: string): string {
  const base = basenameSafe(filePath);
  if (base === "<unset>") return base;
  const lower = base.toLowerCase();
  if (
    lower === "obsidian.exe" ||
    lower === "vault-icon.ico" ||
    lower === "custom-icon.ico" ||
    /^vault-icon-[0-9a-z]+(?:-[0-9a-z]+)?\.ico$/i.test(base)
  ) {
    return base;
  }
  const extMatch = lower.match(/(\.[a-z0-9]{1,8})$/);
  return extMatch ? `<external>${extMatch[1]}` : "<external>";
}

function classifyAppIdMatch(
  lnkAppId: string,
  expectedAppId: string,
  expectedHash8: string,
): PinnedShortcutDiag["appIdMatch"] {
  const clean = lnkAppId.trim();
  if (!clean) return "unset";
  if (clean.toLowerCase() === "obsidian") return "default-obsidian";
  if (clean.toLowerCase() === expectedAppId.toLowerCase()) return "exact";

  const marker = `-${expectedHash8.toLowerCase()}`;
  const lowerClean = clean.toLowerCase();
  const lowerExpected = expectedAppId.toLowerCase();
  if (!lowerClean.includes(marker)) {
    return "different-vault";
  }

  const cleanRev = lowerClean.match(/\.r(\d+)$/)?.[1] ?? "0";
  const expectedRev = lowerExpected.match(/\.r(\d+)$/)?.[1] ?? "0";
  const cleanIconTag = lowerClean.match(/\.i([0-9a-z-]+)(?:\.r\d+)?$/)?.[1] ?? "";
  const expectedIconTag = lowerExpected.match(/\.i([0-9a-z-]+)(?:\.r\d+)?$/)?.[1] ?? "";

  if (cleanIconTag !== expectedIconTag) return "stale-icon-hash";
  if (cleanRev !== expectedRev) return "stale-rev";
  return "other-suffix";
}

export interface InspectPinnedShortcutsOptions {
  expectedAppId: string;
  expectedHash8: string;
  vaultName: string;
  pluginDir: string;
  activeIconPath: string;
  userPinnedDir?: string;
}

export function inspectPinnedShortcuts(
  options: InspectPinnedShortcutsOptions,
): PinnedShortcutsSummary {
  const appData = process.env.APPDATA ?? "";
  const basePinnedDir =
    options.userPinnedDir ??
    (appData
      ? path.join(appData, "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned")
      : "");

  if (!basePinnedDir || !fs.existsSync(basePinnedDir)) {
    return {
      scanned: false,
      totalObsidianLinks: 0,
      totalVaultLinks: 0,
      matchedVaultLinks: [],
    };
  }

  const candidates: Array<{ source: "TaskBar" | "Implicit"; filePath: string }> = [];
  try {
    const taskBarDir = path.join(basePinnedDir, "TaskBar");
    if (fs.existsSync(taskBarDir)) {
      for (const entry of fs.readdirSync(taskBarDir)) {
        if (entry.toLowerCase().endsWith(".lnk")) {
          candidates.push({ source: "TaskBar", filePath: path.join(taskBarDir, entry) });
        }
      }
    }

    const implicitDir = path.join(basePinnedDir, "ImplicitAppShortcuts");
    if (fs.existsSync(implicitDir)) {
      for (const sub of fs.readdirSync(implicitDir)) {
        const subPath = path.join(implicitDir, sub);
        try {
          const stat = fs.statSync(subPath);
          if (stat.isDirectory()) {
            for (const entry of fs.readdirSync(subPath)) {
              if (entry.toLowerCase().endsWith(".lnk")) {
                candidates.push({ source: "Implicit", filePath: path.join(subPath, entry) });
              }
            }
          } else if (sub.toLowerCase().endsWith(".lnk")) {
            candidates.push({ source: "Implicit", filePath: subPath });
          }
        } catch {
          // Ignore unreadable subdirectory
        }
      }
    }
  } catch (err) {
    return {
      scanned: false,
      totalObsidianLinks: 0,
      totalVaultLinks: 0,
      matchedVaultLinks: [],
      scanError: redactSensitivePaths(err instanceof Error ? err.message : String(err)),
    };
  }

  const normalizedPluginDir = options.pluginDir ? normalizeVaultPath(options.pluginDir, true) : "";
  const normalizedActiveIcon = options.activeIconPath
    ? normalizeVaultPath(options.activeIconPath, true)
    : "";
  const encodedVaultParam = `vault=${encodeURIComponent(options.vaultName)}`.toLowerCase();
  const hashMarker = `-${options.expectedHash8.toLowerCase()}`;

  let totalObsidianLinks = 0;
  let totalVaultLinks = 0;
  const matchedVaultLinks: PinnedShortcutDiag[] = [];

  for (const item of candidates) {
    try {
      const raw = fs.readFileSync(item.filePath);
      const parsed = parseWindowsLnkBuffer(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
      if (!parsed) continue;

      const appIdLower = parsed.appId.toLowerCase();
      const argsLower = `${parsed.argumentsText} ${parsed.relaunchCommand}`.toLowerCase();
      const targetLower = parsed.targetHint.toLowerCase();
      const rawIcon = parsed.iconLocation || parsed.envIconLocation || stripIconResourceIndex(parsed.relaunchIconResource);
      const iconLower = rawIcon.toLowerCase();

      const isObsidian =
        appIdLower === "obsidian" ||
        appIdLower.startsWith("obsidian.") ||
        argsLower.includes("obsidian://") ||
        targetLower.endsWith("obsidian.exe") ||
        iconLower.includes("taskbar-vaults");

      if (!isObsidian) continue;
      totalObsidianLinks += 1;

      if (appIdLower.startsWith("obsidian.vault.")) {
        totalVaultLinks += 1;
      }

      const expandedIcon = expandWindowsEnvVars(stripIconResourceIndex(rawIcon));
      const normIcon = expandedIcon ? normalizeVaultPath(expandedIcon, true) : "";
      const iconInPluginDir = Boolean(
        normalizedPluginDir && normIcon && normIcon.startsWith(`${normalizedPluginDir}\\`),
      );
      const matchesThisVault =
        appIdLower.includes(hashMarker) ||
        iconInPluginDir ||
        (Boolean(options.vaultName) && argsLower.includes(encodedVaultParam));

      if (!matchesThisVault) continue;

      const stat = fs.statSync(item.filePath);
      const iconExists = expandedIcon ? fs.existsSync(expandedIcon) : null;
      const matchesActiveIcon = Boolean(
        normalizedActiveIcon && normIcon && normIcon === normalizedActiveIcon,
      );
      const iconFile = redactIconFilenameForDiagnostics(expandedIcon);
      const relaunchBase = parsed.relaunchIconResource
        ? redactIconFilenameForDiagnostics(expandWindowsEnvVars(parsed.relaunchIconResource))
        : "";

      matchedVaultLinks.push({
        source: item.source,
        appIdRedacted: redactAnyObsidianAppId(parsed.appId),
        appIdMatch: classifyAppIdMatch(parsed.appId, options.expectedAppId, options.expectedHash8),
        iconFile,
        iconIndex: parsed.iconIndex,
        iconExists,
        iconInPluginDir,
        matchesActiveIcon,
        iconPathLen: expandedIcon.length,
        relaunchIconFile: relaunchBase && relaunchBase !== iconFile ? relaunchBase : "",
        mtimeIso: stat.mtime.toISOString(),
      });
    } catch {
      // Ignore single corrupted or locked .lnk file
    }
  }

  matchedVaultLinks.sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso));

  return {
    scanned: true,
    totalObsidianLinks,
    totalVaultLinks,
    matchedVaultLinks,
  };
}

export function inspectPluginDirFiles(
  pluginDir: string,
  activeIconPath: string,
): PluginDirFilesDiag {
  const result: PluginDirFilesDiag = {
    iconPathLen: activeIconPath ? activeIconPath.length : 0,
    iconRealpathDiffers: false,
    iconMtimeIso: "",
    dataJsonMtimeIso: "",
    icoFiles: [],
  };

  if (activeIconPath && fs.existsSync(activeIconPath)) {
    try {
      const stat = fs.statSync(activeIconPath);
      result.iconMtimeIso = stat.mtime.toISOString();
      const resolved = path.resolve(activeIconPath);
      const real = fs.realpathSync(activeIconPath);
      result.iconRealpathDiffers =
        normalizeVaultPath(resolved, process.platform === "win32") !==
        normalizeVaultPath(real, process.platform === "win32");
    } catch {
      // Ignore stat/realpath failure
    }
  }

  if (!pluginDir || !fs.existsSync(pluginDir)) {
    return result;
  }

  try {
    const dataPath = path.join(pluginDir, "data.json");
    if (fs.existsSync(dataPath)) {
      result.dataJsonMtimeIso = fs.statSync(dataPath).mtime.toISOString();
    }
  } catch {
    // Ignore
  }

  try {
    const entries: PluginDirIcoEntry[] = [];
    for (const name of fs.readdirSync(pluginDir)) {
      if (!name.toLowerCase().endsWith(".ico")) continue;
      try {
        const st = fs.statSync(path.join(pluginDir, name));
        entries.push({
          name: redactIconFilenameForDiagnostics(name),
          bytes: st.size,
          mtimeIso: st.mtime.toISOString(),
        });
      } catch {
        // Ignore single unreadable file
      }
    }
    entries.sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso));
    result.icoFiles = entries.slice(0, 10);
  } catch {
    // Ignore directory read error
  }

  return result;
}

export function detectSyncSignals(vaultBasePath: string, configDir: string): string[] {
  const signals: string[] = [];
  if (!vaultBasePath) return signals;

  const lower = vaultBasePath.toLowerCase();
  const cloudMarkers: ReadonlyArray<readonly [string, string]> = [
    ["onedrive", "onedrive"],
    ["dropbox", "dropbox"],
    ["icloud", "icloud"],
    ["mobile documents", "icloud"],
    ["google drive", "gdrive"],
    ["googledrive", "gdrive"],
    ["nextcloud", "nextcloud"],
    ["owncloud", "owncloud"],
    ["proton drive", "protondrive"],
    ["protondrive", "protondrive"],
    ["syncthing", "syncthing-path"],
  ];

  for (const [needle, label] of cloudMarkers) {
    if (lower.includes(needle) && !signals.includes(label)) {
      signals.push(label);
    }
  }

  try {
    const corePluginsPath = path.join(vaultBasePath, configDir, "core-plugins.json");
    if (fs.existsSync(corePluginsPath)) {
      const parsed = JSON.parse(fs.readFileSync(corePluginsPath, "utf8")) as unknown;
      if (Array.isArray(parsed)) {
        if (parsed.includes("sync")) signals.push("obsidian-sync");
      } else if (parsed && typeof parsed === "object" && (parsed as Record<string, unknown>).sync === true) {
        signals.push("obsidian-sync");
      }
    }
  } catch {
    // Ignore malformed core-plugins.json
  }

  try {
    if (fs.existsSync(path.join(vaultBasePath, ".git"))) {
      signals.push("git");
    }
    if (fs.existsSync(path.join(vaultBasePath, ".stfolder"))) {
      signals.push("syncthing");
    }
  } catch {
    // Ignore
  }

  return signals;
}

export function inspectWindowsIconCache(explorerCacheDir?: string): WinIconCacheDiag {
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const dir =
    explorerCacheDir ??
    (localAppData ? path.join(localAppData, "Microsoft", "Windows", "Explorer") : "");

  if (!dir || !fs.existsSync(dir)) {
    return {
      available: false,
      dbCount: 0,
      totalBytes: 0,
      newestMtimeIso: "",
      oldestMtimeIso: "",
    };
  }

  try {
    let dbCount = 0;
    let totalBytes = 0;
    let newestMs = 0;
    let oldestMs = Number.POSITIVE_INFINITY;

    for (const entry of fs.readdirSync(dir)) {
      const lower = entry.toLowerCase();
      if (!lower.startsWith("iconcache_") || !lower.endsWith(".db")) continue;
      try {
        const st = fs.statSync(path.join(dir, entry));
        dbCount += 1;
        totalBytes += st.size;
        if (st.mtimeMs > newestMs) newestMs = st.mtimeMs;
        if (st.mtimeMs < oldestMs) oldestMs = st.mtimeMs;
      } catch {
        // Ignore locked file
      }
    }

    return {
      available: true,
      dbCount,
      totalBytes,
      newestMtimeIso: newestMs > 0 ? new Date(newestMs).toISOString() : "",
      oldestMtimeIso: Number.isFinite(oldestMs) ? new Date(oldestMs).toISOString() : "",
    };
  } catch {
    return {
      available: false,
      dbCount: 0,
      totalBytes: 0,
      newestMtimeIso: "",
      oldestMtimeIso: "",
    };
  }
}

export function inspectObsidianVaultsRegistry(
  currentVaultSlug: string,
  obsidianConfigPath?: string,
): ObsidianVaultsSummary {
  const appData = process.env.APPDATA ?? "";
  const configPath = obsidianConfigPath ?? (appData ? path.join(appData, "Obsidian", "obsidian.json") : "");
  if (!configPath || !fs.existsSync(configPath)) {
    return { available: false, totalVaults: 0, openVaults: 0, sameSlugCount: 0 };
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
      vaults?: Record<string, { path?: string; open?: boolean }>;
    };
    const vaults = parsed?.vaults;
    if (!vaults || typeof vaults !== "object") {
      return { available: false, totalVaults: 0, openVaults: 0, sameSlugCount: 0 };
    }

    let totalVaults = 0;
    let openVaults = 0;
    let sameSlugCount = 0;

    for (const entry of Object.values(vaults)) {
      if (!entry || typeof entry !== "object") continue;
      totalVaults += 1;
      if (entry.open === true) openVaults += 1;
      if (typeof entry.path === "string" && entry.path.trim()) {
        const name = basenameSafe(entry.path);
        if (buildAsciiSlug(name) === currentVaultSlug) {
          sameSlugCount += 1;
        }
      }
    }

    return { available: true, totalVaults, openVaults, sameSlugCount };
  } catch {
    return { available: false, totalVaults: 0, openVaults: 0, sameSlugCount: 0 };
  }
}

declare const require: ((id: string) => unknown) | undefined;

export function probeNativeImage(iconPath: string): string {
  if (!iconPath || !fs.existsSync(iconPath)) {
    return "missing";
  }
  if (typeof require !== "function") {
    return "unavailable";
  }

  const loaders = [
    () => (require("electron") as { nativeImage?: { createFromPath?: (p: string) => unknown } })?.nativeImage,
    () =>
      (require("@electron/remote") as { nativeImage?: { createFromPath?: (p: string) => unknown } })
        ?.nativeImage,
  ];

  for (const load of loaders) {
    try {
      const nativeImage = load();
      if (nativeImage && typeof nativeImage.createFromPath === "function") {
        const img = nativeImage.createFromPath(iconPath) as {
          isEmpty?: () => boolean;
          getSize?: () => { width: number; height: number };
        };
        if (!img) return "empty";
        if (typeof img.isEmpty === "function" && img.isEmpty()) return "empty";
        if (typeof img.getSize === "function") {
          const sz = img.getSize();
          return `ok (${sz.width}x${sz.height})`;
        }
        return "ok";
      }
    } catch {
      // Try next loader
    }
  }

  return "unavailable";
}

export function readDiagnosticHistory(pluginDir: string): DiagHistoryEntry[] {
  if (!pluginDir) return [];
  const filePath = path.join(pluginDir, DIAG_HISTORY_FILENAME);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    const entries: DiagHistoryEntry[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (typeof obj.ts === "string" && typeof obj.event === "string") {
        entries.push({
          ts: obj.ts,
          event: obj.event,
          ver: typeof obj.ver === "string" ? obj.ver : "",
          obs: typeof obj.obs === "string" ? obj.obs : "",
          osBuild: typeof obj.osBuild === "string" ? obj.osBuild : "",
          detail: typeof obj.detail === "string" ? redactSensitivePaths(obj.detail) : "",
        });
      }
    }
    return entries.slice(-MAX_DIAG_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export function appendDiagnosticEvent(pluginDir: string, entry: DiagHistoryEntry): void {
  if (!pluginDir) return;
  try {
    if (!fs.existsSync(pluginDir)) return;
    const history = readDiagnosticHistory(pluginDir);
    history.push({
      ts: entry.ts,
      event: entry.event,
      ver: entry.ver,
      obs: entry.obs,
      osBuild: entry.osBuild,
      detail: redactSensitivePaths(entry.detail),
    });
    const trimmed = history.slice(-MAX_DIAG_HISTORY_ENTRIES);
    fs.writeFileSync(
      path.join(pluginDir, DIAG_HISTORY_FILENAME),
      JSON.stringify(trimmed, null, 2),
      "utf8",
    );
  } catch {
    // Diagnostics persistence must never break plugin behavior
  }
}

const WINDOWS_DEEP_PROBE_PS = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$iconPath = $env:TV_PROBE_ICON
$iconAttrs = 'none'
$iconLinkType = 'none'
if ($iconPath -and (Test-Path -LiteralPath $iconPath)) {
  try {
    $iconAttrs = [System.IO.File]::GetAttributes($iconPath).ToString()
  } catch { $iconAttrs = 'error' }
  try {
    $it = Get-Item -LiteralPath $iconPath -Force
    if ($it.LinkType) { $iconLinkType = [string]$it.LinkType }
  } catch {}
} elseif ($iconPath) {
  $iconAttrs = 'missing'
}

$glom = 'default'
$mmGlom = 'default'
$tbAlign = 'default'
try {
  $adv = Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced'
  if ($null -ne $adv.TaskbarGlomLevel) { $glom = [string]$adv.TaskbarGlomLevel }
  if ($null -ne $adv.MMTaskbarGlomLevel) { $mmGlom = [string]$adv.MMTaskbarGlomLevel }
  if ($null -ne $adv.TaskbarAl) { $tbAlign = [string]$adv.TaskbarAl }
} catch {}

$explorerStart = ''
try {
  $exp = Get-Process -Name explorer | Sort-Object StartTime -Descending | Select-Object -First 1
  if ($exp -and $exp.StartTime) { $explorerStart = $exp.StartTime.ToUniversalTime().ToString('o') }
} catch {}

$whitelist = @(
  'ExplorerPatcher','ep_dwm','StartAllBack','StartAllBackCfg','Windhawk',
  'Start11','Start11Srv','TranslucentTB','RoundedTB','TaskbarX','RetroBar','DisplayFusion'
)
$mods = @()
try {
  $running = @(Get-Process | ForEach-Object { $_.ProcessName })
  foreach ($w in $whitelist) {
    if ($running -contains $w) { $mods += $w }
  }
  $expProc = Get-Process -Name explorer | Select-Object -First 1
  if ($expProc) {
    foreach ($m in $expProc.Modules) {
      $mn = [string]$m.ModuleName
      if ($mn -match 'ep_taskbar|ExplorerPatcher|StartAllBack|windhawk|Start11') {
        $tag = ($mn -replace '\\.dll$','')
        if ($mods -notcontains $tag) { $mods += $tag }
      }
    }
  }
} catch {}

$hwndStatus = 'unavailable'
$hwndError = ''
$liveWindows = @()

$cs = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class TvDiagProbe {
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct PROPERTYKEY { public Guid fmtid; public uint pid; }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    public struct PROPVARIANT {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr ptrVal;
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPropertyStore {
        [PreserveSig] int GetCount(out uint cProps);
        [PreserveSig] int GetAt(uint iProp, out PROPERTYKEY pkey);
        [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        [PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        [PreserveSig] int Commit();
    }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);
    [DllImport("shell32.dll")] private static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid riid, out IPropertyStore ppv);
    [DllImport("ole32.dll")] private static extern int PropVariantClear(ref PROPVARIANT pvar);

    private static readonly Guid IID_IPropertyStore = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    private static readonly Guid FMTID_AppUserModel = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");

    private static string ReadStr(IPropertyStore store, uint pid) {
        var key = new PROPERTYKEY { fmtid = FMTID_AppUserModel, pid = pid };
        PROPVARIANT pv;
        if (store.GetValue(ref key, out pv) != 0) return "";
        try {
            if (pv.vt == 31 && pv.ptrVal != IntPtr.Zero) return Marshal.PtrToStringUni(pv.ptrVal) ?? "";
            return "";
        } finally { PropVariantClear(ref pv); }
    }

    private static string ProbeIcon(IntPtr hWnd, int which) {
        IntPtr res = IntPtr.Zero;
        IntPtr ok = SendMessageTimeout(hWnd, 0x007F, new IntPtr(which), IntPtr.Zero, 2, 120, out res);
        if (ok == IntPtr.Zero) return "unknown";
        return res != IntPtr.Zero ? "ok" : "null";
    }

    public static List<Dictionary<string, object>> Inspect() {
        var pids = new HashSet<uint>();
        foreach (var p in Process.GetProcessesByName("Obsidian")) { pids.Add((uint)p.Id); }
        var rows = new List<Dictionary<string, object>>();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (!pids.Contains(pid)) return true;
            var sb = new StringBuilder(256);
            GetWindowText(hWnd, sb, sb.Capacity);
            if (string.IsNullOrWhiteSpace(sb.ToString())) return true;

            var row = new Dictionary<string, object>();
            row["pid"] = (int)pid;
            row["hIconSmall"] = ProbeIcon(hWnd, 0);
            row["hIconBig"] = ProbeIcon(hWnd, 1);

            Guid iid = IID_IPropertyStore;
            IPropertyStore store;
            int hr = SHGetPropertyStoreForWindow(hWnd, ref iid, out store);
            if (hr == 0 && store != null) {
                uint cnt;
                store.GetCount(out cnt);
                row["propCount"] = (int)cnt;
                row["appId"] = ReadStr(store, 5);
                row["relaunchIcon"] = ReadStr(store, 3);
                row["hasRelaunchCmd"] = !string.IsNullOrEmpty(ReadStr(store, 2));
                row["hasDisplayName"] = !string.IsNullOrEmpty(ReadStr(store, 4));
                Marshal.ReleaseComObject(store);
            } else {
                row["propCount"] = -1;
                row["appId"] = "";
                row["relaunchIcon"] = "";
                row["hasRelaunchCmd"] = false;
                row["hasDisplayName"] = false;
            }
            rows.Add(row);
            return true;
        }, IntPtr.Zero);
        return rows;
    }
}
"@

try {
  Add-Type -TypeDefinition $cs -Language CSharp -ErrorAction Stop
  $liveWindows = @([TvDiagProbe]::Inspect())
  $hwndStatus = 'ok'
} catch {
  $hwndStatus = 'error'
  $hwndError = $_.Exception.Message
}

$out = @{
  iconAttrs = $iconAttrs
  iconLinkType = $iconLinkType
  taskbarGlom = "main=$glom,mm=$mmGlom,align=$tbAlign"
  explorerStartedAt = $explorerStart
  taskbarMods = @($mods)
  hwndProbeStatus = $hwndStatus
  hwndProbeError = $hwndError
  liveWindows = @($liveWindows)
}
$out | ConvertTo-Json -Depth 5 -Compress
`;

interface RawLiveWindowJson {
  pid?: number;
  propCount?: number;
  appId?: string;
  relaunchIcon?: string;
  hasRelaunchCmd?: boolean;
  hasDisplayName?: boolean;
  hIconSmall?: string;
  hIconBig?: string;
}

interface RawDeepProbeJson {
  iconAttrs?: string;
  iconLinkType?: string;
  taskbarGlom?: string;
  explorerStartedAt?: string;
  taskbarMods?: string[];
  hwndProbeStatus?: string;
  hwndProbeError?: string;
  liveWindows?: RawLiveWindowJson[];
}

function classifyLiveWindowAppId(
  rawAppId: string,
  expectedAppId: string,
  expectedHash8: string,
): LiveWindowProbeEntry["appIdMatch"] {
  const clean = rawAppId.trim();
  if (!clean) return "unset";
  if (clean.toLowerCase() === "obsidian") return "default-obsidian";
  if (clean.toLowerCase() === expectedAppId.toLowerCase()) return "exact";
  if (clean.toLowerCase().includes(`-${expectedHash8.toLowerCase()}`)) return "same-vault-stale";
  if (clean.toLowerCase().startsWith("obsidian.vault.")) return "other-vault";
  return "other";
}

function normalizeIconCheck(val: unknown): "ok" | "null" | "unknown" {
  if (val === "ok" || val === "null") return val;
  return "unknown";
}

export interface RunDeepProbeOptions {
  activeIconPath: string;
  expectedAppId: string;
  expectedHash8: string;
  currentPid: number;
  parentPid?: number;
}

/**
 * Runs an on-demand, privacy-safe Windows diagnostic probe (NTFS attributes, taskbar
 * registry/mods, explorer uptime, and live HWND property store + WM_GETICON check).
 * Never invoked automatically during plugin startup.
 */
export async function runWindowsDeepProbe(
  options: RunDeepProbeOptions,
): Promise<WindowsDeepProbeResult> {
  if (process.platform !== "win32") {
    return {
      status: "unsupported",
      probedAt: new Date().toISOString(),
      durationMs: 0,
      iconAttrs: "n/a",
      iconLinkType: "n/a",
      taskbarGlom: "n/a",
      explorerStartedAt: "",
      taskbarMods: [],
      hwndProbeStatus: "unavailable",
      liveWindows: [],
    };
  }

  const startedAt = Date.now();
  const encoded = Buffer.from(WINDOWS_DEEP_PROBE_PS, "utf16le").toString("base64");
  const normalizedActiveIcon = options.activeIconPath
    ? normalizeVaultPath(options.activeIconPath, true)
    : "";

  return new Promise<WindowsDeepProbeResult>((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      {
        timeout: DEEP_PROBE_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          TV_PROBE_ICON: options.activeIconPath || "",
        },
      },
      (err, stdout) => {
        const durationMs = Date.now() - startedAt;
        const probedAt = new Date().toISOString();

        if (err && !stdout?.trim()) {
          resolve({
            status: "error",
            probedAt,
            durationMs,
            iconAttrs: "unknown",
            iconLinkType: "unknown",
            taskbarGlom: "unknown",
            explorerStartedAt: "",
            taskbarMods: [],
            hwndProbeStatus: "error",
            liveWindows: [],
            error: redactSensitivePaths(err.message || "PowerShell probe failed"),
          });
          return;
        }

        try {
          const text = stdout.trim();
          const jsonStart = text.indexOf("{");
          const parsed = JSON.parse(jsonStart >= 0 ? text.slice(jsonStart) : text) as RawDeepProbeJson;

          const rawWins = Array.isArray(parsed.liveWindows) ? parsed.liveWindows : [];
          const liveWindows: LiveWindowProbeEntry[] = rawWins.map((w) => {
            const rawAppId = typeof w.appId === "string" ? w.appId : "";
            const rawIconRes = typeof w.relaunchIcon === "string" ? w.relaunchIcon : "";
            const cleanedIconPath = stripIconResourceIndex(rawIconRes);
            const normIconPath = cleanedIconPath ? normalizeVaultPath(cleanedIconPath, true) : "";

            return {
              isCurrentPid:
                typeof w.pid === "number" &&
                (w.pid === options.currentPid ||
                  (typeof options.parentPid === "number" &&
                    options.parentPid > 0 &&
                    w.pid === options.parentPid)),
              propCount: typeof w.propCount === "number" ? w.propCount : -1,
              appIdRedacted: redactAnyObsidianAppId(rawAppId),
              appIdMatch: classifyLiveWindowAppId(
                rawAppId,
                options.expectedAppId,
                options.expectedHash8,
              ),
              relaunchIconFile: redactIconFilenameForDiagnostics(cleanedIconPath),
              relaunchIconMatchesActive: Boolean(
                normalizedActiveIcon && normIconPath && normIconPath === normalizedActiveIcon,
              ),
              hasRelaunchCmd: Boolean(w.hasRelaunchCmd),
              hasDisplayName: Boolean(w.hasDisplayName),
              hIconSmall: normalizeIconCheck(w.hIconSmall),
              hIconBig: normalizeIconCheck(w.hIconBig),
            };
          });

          const hwndStatus =
            parsed.hwndProbeStatus === "ok" || parsed.hwndProbeStatus === "error"
              ? parsed.hwndProbeStatus
              : "unavailable";

          resolve({
            status: "ok",
            probedAt,
            durationMs,
            iconAttrs: typeof parsed.iconAttrs === "string" ? parsed.iconAttrs : "unknown",
            iconLinkType: typeof parsed.iconLinkType === "string" ? parsed.iconLinkType : "none",
            taskbarGlom: typeof parsed.taskbarGlom === "string" ? parsed.taskbarGlom : "unknown",
            explorerStartedAt:
              typeof parsed.explorerStartedAt === "string" ? parsed.explorerStartedAt : "",
            taskbarMods: Array.isArray(parsed.taskbarMods)
              ? parsed.taskbarMods.filter((x): x is string => typeof x === "string")
              : [],
            hwndProbeStatus: hwndStatus,
            hwndProbeError:
              typeof parsed.hwndProbeError === "string" && parsed.hwndProbeError
                ? redactSensitivePaths(parsed.hwndProbeError)
                : undefined,
            liveWindows,
          });
        } catch (parseErr) {
          resolve({
            status: "error",
            probedAt,
            durationMs,
            iconAttrs: "unknown",
            iconLinkType: "unknown",
            taskbarGlom: "unknown",
            explorerStartedAt: "",
            taskbarMods: [],
            hwndProbeStatus: "error",
            liveWindows: [],
            error: redactSensitivePaths(
              parseErr instanceof Error ? parseErr.message : String(parseErr),
            ),
          });
        }
      },
    );
  });
}
