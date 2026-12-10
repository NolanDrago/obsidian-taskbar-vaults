import * as fs from "node:fs";
import { extractLargestPngFromBuffer } from "./icon-codec.ts";
import type {
  BaseIconExtractSource,
  LastApplyMode,
  VaultIdentity,
  WindowHandleSource,
} from "./types.ts";

export interface ElectronAppDetailsOptions {
  appId?: string;
  appIconPath?: string;
  appIconIndex?: number;
  relaunchCommand?: string;
  relaunchDisplayName?: string;
}

export interface ElectronBrowserWindowLike {
  setAppDetails(options: ElectronAppDetailsOptions): void;
  setIcon?(icon: unknown): void;
  isDestroyed?(): boolean;
}

interface ElectronAwareWindow extends Window {
  electronWindow?: ElectronBrowserWindowLike;
}

declare const require: ((id: string) => unknown) | undefined;

const lastAppliedIconByWindow = new WeakMap<Window, string>();
const lastAppliedAppIdByWindow = new WeakMap<Window, string>();
let lastWindowHandleSource: WindowHandleSource = "none";
let lastWindowHasSetIcon = false;
let lastWindowApplyMode: LastApplyMode = "none";
const TASKBAR_BOUNCE_DELAY_MS = 280;
const FILE_ICON_TIMEOUT_MS = 3000;

export function getLastWin32BridgeInfo(): {
  windowHandleSource: WindowHandleSource;
  hasSetIcon: boolean;
  lastApplyMode: LastApplyMode;
} {
  return {
    windowHandleSource: lastWindowHandleSource,
    hasSetIcon: lastWindowHasSetIcon,
    lastApplyMode: lastWindowApplyMode,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function resolveWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: number | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = window.setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) {
      window.clearTimeout(timer);
    }
  }
}

export function isWindowsPlatform(): boolean {
  return typeof process !== "undefined" && process.platform === "win32";
}

export function resolveElectronWindow(win: Window): ElectronBrowserWindowLike | null {
  const aware = win as ElectronAwareWindow;
  if (aware.electronWindow && typeof aware.electronWindow.setAppDetails === "function") {
    lastWindowHandleSource = "electronWindow";
    lastWindowHasSetIcon = typeof aware.electronWindow.setIcon === "function";
    return aware.electronWindow;
  }

  // Fallback only for the primary window
  if (typeof window !== "undefined" && win === window && typeof require === "function") {
    try {
      const remote = require("@electron/remote") as {
        getCurrentWindow?: () => ElectronBrowserWindowLike;
      };
      const bw = remote?.getCurrentWindow?.();
      if (bw && typeof bw.setAppDetails === "function") {
        lastWindowHandleSource = "@electron/remote";
        lastWindowHasSetIcon = typeof bw.setIcon === "function";
        return bw;
      }
    } catch {
      // Ignore if @electron/remote is unavailable
    }

    try {
      const electron = require("electron") as {
        remote?: { getCurrentWindow?: () => ElectronBrowserWindowLike };
      };
      const bw = electron?.remote?.getCurrentWindow?.();
      if (bw && typeof bw.setAppDetails === "function") {
        lastWindowHandleSource = "electron.remote";
        lastWindowHasSetIcon = typeof bw.setIcon === "function";
        return bw;
      }
    } catch {
      // Ignore if electron.remote is unavailable
    }
  }

  return null;
}

async function resolveDefaultAppNativeIcon(execPath?: string): Promise<unknown> {
  if (!execPath || !fs.existsSync(execPath) || typeof require !== "function") {
    return null;
  }
  const loaders = [
    () => (require("@electron/remote") as { app?: { getFileIcon?: (p: string, o?: { size: string }) => Promise<unknown> } })?.app,
    () => (require("electron") as { remote?: { app?: { getFileIcon?: (p: string, o?: { size: string }) => Promise<unknown> } } })?.remote?.app,
  ];
  for (const load of loaders) {
    try {
      const app = load();
      if (app && typeof app.getFileIcon === "function") {
        const icon = await resolveWithTimeout(
          app.getFileIcon(execPath, { size: "large" }),
          FILE_ICON_TIMEOUT_MS,
        );
        if (icon) return icon;
      }
    } catch {
      // Try next loader
    }
  }
  return null;
}

const MAX_PE_RSRC_BYTES = 16 * 1024 * 1024;

/**
 * Reads only the PE `.rsrc` section of a Windows executable (e.g. Obsidian.exe)
 * and extracts its highest-resolution embedded PNG icon without loading the full binary.
 */
function extractPngFromPeResourceSection(execPath: string): Uint8Array | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(execPath, "r");
    const headerBuf = Buffer.alloc(4096);
    const headerBytes = fs.readSync(fd, headerBuf, 0, headerBuf.length, 0);
    if (headerBytes < 64) return null;

    // Verify DOS "MZ" header
    if (headerBuf[0] !== 0x4d || headerBuf[1] !== 0x5a) return null;
    const peOffset = headerBuf.readUInt32LE(0x3c);
    if (peOffset + 24 > headerBytes) return null;

    // Verify "PE\0\0" signature
    if (
      headerBuf[peOffset] !== 0x50 ||
      headerBuf[peOffset + 1] !== 0x45 ||
      headerBuf[peOffset + 2] !== 0x00 ||
      headerBuf[peOffset + 3] !== 0x00
    ) {
      return null;
    }

    const numSections = headerBuf.readUInt16LE(peOffset + 6);
    const optHeaderSize = headerBuf.readUInt16LE(peOffset + 20);
    const sectionTableOffset = peOffset + 24 + optHeaderSize;
    const sectionTableEnd = sectionTableOffset + numSections * 40;

    let tableBuf = headerBuf;
    let tableBase = sectionTableOffset;
    if (sectionTableEnd > headerBytes) {
      tableBuf = Buffer.alloc(numSections * 40);
      const read = fs.readSync(fd, tableBuf, 0, tableBuf.length, sectionTableOffset);
      if (read < tableBuf.length) return null;
      tableBase = 0;
    }

    for (let i = 0; i < numSections; i++) {
      const off = tableBase + i * 40;
      const name = tableBuf.toString("ascii", off, off + 8).replace(/\0+$/, "");
      if (name !== ".rsrc") continue;

      const rawSize = tableBuf.readUInt32LE(off + 16);
      const rawPtr = tableBuf.readUInt32LE(off + 20);
      if (rawSize === 0 || rawSize > MAX_PE_RSRC_BYTES) return null;

      const rsrcBuf = Buffer.alloc(rawSize);
      const bytesRead = fs.readSync(fd, rsrcBuf, 0, rawSize, rawPtr);
      if (bytesRead <= 0) return null;

      return extractLargestPngFromBuffer(
        new Uint8Array(rsrcBuf.buffer, rsrcBuf.byteOffset, bytesRead),
      );
    }

    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
  }
}

let cachedExecPath = "";
let cachedExecIconPng: Uint8Array | null = null;
let cachedExecIconSource: BaseIconExtractSource = "untested";

export function getLastBaseIconExtractSource(): BaseIconExtractSource {
  return cachedExecIconSource;
}

/**
 * Extracts the host Obsidian executable's own icon as PNG bytes for corner-overlay composition.
 * Prefers the crisp 256x256 PNG inside the PE `.rsrc` section, falling back to Electron's getFileIcon.
 */
export async function extractExecutableIconPng(execPath?: string): Promise<Uint8Array | null> {
  if (!execPath || !fs.existsSync(execPath)) {
    cachedExecIconSource = "none";
    return null;
  }
  if (cachedExecPath === execPath && cachedExecIconPng) {
    return cachedExecIconPng;
  }

  const pePng = extractPngFromPeResourceSection(execPath);
  if (pePng) {
    cachedExecPath = execPath;
    cachedExecIconPng = pePng;
    cachedExecIconSource = "pe-rsrc";
    return pePng;
  }

  try {
    const nativeImg = (await resolveDefaultAppNativeIcon(execPath)) as {
      toPNG?: () => Buffer | Uint8Array;
    } | null;
    if (nativeImg && typeof nativeImg.toPNG === "function") {
      const buf = nativeImg.toPNG();
      if (buf && buf.byteLength > 0) {
        const copy = new Uint8Array(buf.byteLength);
        copy.set(buf);
        cachedExecPath = execPath;
        cachedExecIconPng = copy;
        cachedExecIconSource = "electron-native";
        return copy;
      }
    }
  } catch {
    // Fall through to null (caller uses procedural fallback)
  }

  cachedExecIconSource = "none";
  return null;
}

export interface ApplyWindowResult {
  ok: boolean;
  error?: string;
}

export interface ApplyGroupResult {
  okCount: number;
  firstError: string;
}

export interface ApplyWindowOptions {
  iconPath?: string;
  fallbackExecIconPath?: string;
  forceTaskbarRefresh?: boolean;
}

function buildAppDetails(
  identity: VaultIdentity,
  effectiveIconPath: string,
  appIdOverride?: string,
): ElectronAppDetailsOptions {
  const details: ElectronAppDetailsOptions = {
    appId: appIdOverride ?? identity.appId,
    relaunchDisplayName: identity.relaunchDisplayName,
    relaunchCommand: identity.relaunchCommand,
  };
  if (effectiveIconPath) {
    details.appIconPath = effectiveIconPath;
    details.appIconIndex = 0;
  }
  return details;
}

function isWindowAlive(win: Window, bw: ElectronBrowserWindowLike): boolean {
  if (win.closed) return false;
  if (typeof bw.isDestroyed === "function" && bw.isDestroyed()) return false;
  return true;
}

/**
 * Applies Windows AppUserModelID, relaunch metadata, and .ico icon to a single BrowserWindow
 * (used for newly opened pop-out windows without disturbing existing windows).
 */
export function applyIdentityToWindow(
  win: Window,
  identity: VaultIdentity,
  options: ApplyWindowOptions = {},
): ApplyWindowResult {
  if (!isWindowsPlatform()) {
    return { ok: false, error: `Unsupported platform: ${process.platform}` };
  }

  const bw = resolveElectronWindow(win);
  if (!bw) {
    return { ok: false, error: "Could not obtain Electron BrowserWindow handle." };
  }
  if (!isWindowAlive(win, bw)) {
    return { ok: false, error: "Target window is already destroyed." };
  }

  try {
    const { iconPath, fallbackExecIconPath } = options;
    const hasCustomIcon = Boolean(iconPath && fs.existsSync(iconPath));
    const effectiveIconPath = hasCustomIcon && iconPath
      ? iconPath
      : (fallbackExecIconPath && fs.existsSync(fallbackExecIconPath) ? fallbackExecIconPath : "");

    const details = buildAppDetails(identity, effectiveIconPath);
    bw.setAppDetails(details);
    if (hasCustomIcon && iconPath && typeof bw.setIcon === "function") {
      bw.setIcon(iconPath);
    }

    lastAppliedIconByWindow.set(win, effectiveIconPath);
    lastAppliedAppIdByWindow.set(win, identity.appId);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Applies taskbar identity across ALL windows of a vault in lockstep.
 * When the icon changes under a new AppUserModelID, Windows 11 Explorer allocates a fresh
 * taskbar cache slot immediately without needing a temp bounce. When the AppUserModelID stays
 * unchanged but a refresh is forced, windows briefly bounce through a temp AppID.
 */
export async function applyIdentityToWindows(
  windows: readonly Window[],
  identity: VaultIdentity,
  options: ApplyWindowOptions = {},
): Promise<ApplyGroupResult> {
  if (!isWindowsPlatform()) {
    return { okCount: 0, firstError: `Unsupported platform: ${process.platform}` };
  }

  const { iconPath, fallbackExecIconPath, forceTaskbarRefresh } = options;
  const hasCustomIcon = Boolean(iconPath && fs.existsSync(iconPath));
  const effectiveIconPath = hasCustomIcon && iconPath
    ? iconPath
    : (fallbackExecIconPath && fs.existsSync(fallbackExecIconPath) ? fallbackExecIconPath : "");

  const targets: Array<{ win: Window; bw: ElectronBrowserWindowLike }> = [];
  let firstError = "";

  for (const win of windows) {
    const bw = resolveElectronWindow(win);
    if (!bw) {
      if (!firstError) firstError = "Could not obtain Electron BrowserWindow handle.";
      continue;
    }
    if (!isWindowAlive(win, bw)) {
      continue;
    }
    targets.push({ win, bw });
  }

  if (targets.length === 0) {
    return { okCount: 0, firstError };
  }

  const iconArg: unknown = hasCustomIcon && iconPath
    ? iconPath
    : await resolveDefaultAppNativeIcon(fallbackExecIconPath);

  const anyIconChanged = targets.some(({ win }) => {
    const prev = lastAppliedIconByWindow.get(win);
    return prev !== undefined && prev !== effectiveIconPath;
  });
  const anySameAppId = targets.some(({ win }) => lastAppliedAppIdByWindow.get(win) === identity.appId);
  // Only bounce through a temporary AppID when staying on the same AppID;
  // switching to a distinct AppID already gives Windows 11 Explorer a clean cache slot.
  const shouldBounce = Boolean(anySameAppId && (forceTaskbarRefresh || anyIconChanged));
  lastWindowApplyMode = shouldBounce ? "bounce" : "direct";

  const finalDetails = buildAppDetails(identity, effectiveIconPath);

  if (shouldBounce) {
    const nonce = `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 4)}`;
    const tempAppId = `${identity.appId.slice(0, 116)}.r${nonce}`;
    const bounceDetails = buildAppDetails(identity, effectiveIconPath, tempAppId);

    // Step 1: Move ALL vault windows out of identity.appId together
    for (const { win, bw } of targets) {
      if (!isWindowAlive(win, bw)) continue;
      try {
        if (iconArg && typeof bw.setIcon === "function") {
          bw.setIcon(iconArg);
        }
        bw.setAppDetails(bounceDetails);
      } catch (err) {
        if (!firstError) firstError = err instanceof Error ? err.message : String(err);
      }
    }

    // Step 2: Give Windows 11 Explorer time to discard the emptied group's cached icon
    await sleep(TASKBAR_BOUNCE_DELAY_MS);
  }

  // Step 3: Commit final AppUserModelID + RelaunchIconResource + HICON together
  let okCount = 0;
  for (const { win, bw } of targets) {
    if (!isWindowAlive(win, bw)) continue;
    try {
      bw.setAppDetails(finalDetails);
      if (iconArg && typeof bw.setIcon === "function") {
        bw.setIcon(iconArg);
      }
      lastAppliedIconByWindow.set(win, effectiveIconPath);
      lastAppliedAppIdByWindow.set(win, identity.appId);
      okCount++;
    } catch (err) {
      if (!firstError) firstError = err instanceof Error ? err.message : String(err);
    }
  }

  if (okCount > 0) {
    lastWindowApplyMode = shouldBounce ? "bounce" : "direct";
  }

  return { okCount, firstError };
}

/**
 * Resets a BrowserWindow back to Obsidian's default Windows taskbar group.
 */
export function resetWindowIdentity(win: Window): ApplyWindowResult {
  if (!isWindowsPlatform()) {
    return { ok: false, error: `Unsupported platform: ${process.platform}` };
  }

  lastAppliedIconByWindow.delete(win);
  lastAppliedAppIdByWindow.delete(win);

  const bw = resolveElectronWindow(win);
  if (!bw) {
    return { ok: false, error: "Could not obtain Electron BrowserWindow handle." };
  }
  if (!isWindowAlive(win, bw)) {
    return { ok: true };
  }

  try {
    bw.setAppDetails({
      appId: "obsidian",
      ...(process.execPath && fs.existsSync(process.execPath)
        ? { appIconPath: process.execPath, appIconIndex: 0 }
        : {}),
    });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
