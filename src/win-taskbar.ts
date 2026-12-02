import * as fs from "node:fs";
import type { VaultIdentity } from "./types.ts";

export interface ElectronAppDetailsOptions {
  appId?: string;
  appIconPath?: string;
  appIconIndex?: number;
  relaunchCommand?: string;
  relaunchDisplayName?: string;
}

export interface ElectronBrowserWindowLike {
  setAppDetails(options: ElectronAppDetailsOptions): void;
  setIcon?(icon: string): void;
  isDestroyed?(): boolean;
}

interface ElectronAwareWindow extends Window {
  electronWindow?: ElectronBrowserWindowLike;
}

declare const require: ((id: string) => unknown) | undefined;

export function isWindowsPlatform(): boolean {
  return typeof process !== "undefined" && process.platform === "win32";
}

export function resolveElectronWindow(win: Window): ElectronBrowserWindowLike | null {
  const aware = win as ElectronAwareWindow;
  if (aware.electronWindow && typeof aware.electronWindow.setAppDetails === "function") {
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
        return bw;
      }
    } catch {
      // Ignore if electron.remote is unavailable
    }
  }

  return null;
}

export interface ApplyWindowResult {
  ok: boolean;
  error?: string;
}

/**
 * Applies Windows AppUserModelID, relaunch metadata, and optional .ico icon to a BrowserWindow.
 */
export function applyIdentityToWindow(
  win: Window,
  identity: VaultIdentity,
  iconPath?: string,
  fallbackExecIconPath?: string,
): ApplyWindowResult {
  if (!isWindowsPlatform()) {
    return { ok: false, error: `Unsupported platform: ${process.platform}` };
  }

  const bw = resolveElectronWindow(win);
  if (!bw) {
    return { ok: false, error: "Could not obtain Electron BrowserWindow handle." };
  }
  if (typeof bw.isDestroyed === "function" && bw.isDestroyed()) {
    return { ok: false, error: "Target window is already destroyed." };
  }

  try {
    const details: ElectronAppDetailsOptions = {
      appId: identity.appId,
      relaunchDisplayName: identity.relaunchDisplayName,
      relaunchCommand: identity.relaunchCommand,
    };

    const hasCustomIcon = Boolean(iconPath && fs.existsSync(iconPath));
    if (hasCustomIcon && iconPath) {
      details.appIconPath = iconPath;
      details.appIconIndex = 0;
    } else if (fallbackExecIconPath && fs.existsSync(fallbackExecIconPath)) {
      details.appIconPath = fallbackExecIconPath;
      details.appIconIndex = 0;
    }

    bw.setAppDetails(details);

    if (hasCustomIcon && iconPath && typeof bw.setIcon === "function") {
      bw.setIcon(iconPath);
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Resets a BrowserWindow back to Obsidian's default Windows taskbar group.
 */
export function resetWindowIdentity(win: Window): ApplyWindowResult {
  if (!isWindowsPlatform()) {
    return { ok: false, error: `Unsupported platform: ${process.platform}` };
  }

  const bw = resolveElectronWindow(win);
  if (!bw) {
    return { ok: false, error: "Could not obtain Electron BrowserWindow handle." };
  }
  if (typeof bw.isDestroyed === "function" && bw.isDestroyed()) {
    return { ok: true };
  }

  try {
    bw.setAppDetails({ appId: "obsidian" });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
