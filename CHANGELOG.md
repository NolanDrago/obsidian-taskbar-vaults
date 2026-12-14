# Changelog

All notable changes to **Taskbar Vaults** will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.1] - 2026-12-14

### Added
- **Actionable Windows taskbar diagnostics (#3):** Expanded the privacy-safe **Diagnostics** report so blank or missing pinned-icon issues can be diagnosed in a single paste without exposing local paths, usernames, vault names, or custom filenames:
  - Pure TypeScript MS-SHLLINK (`.lnk`) parser inspecting both `User Pinned\TaskBar` and `User Pinned\ImplicitAppShortcuts` for AppID drift (`exact`, `stale-icon-hash`, `stale-rev`), broken `.ico` links, and duplicate stale shortcuts.
  - Persistent cross-restart event history (`diag-history.json`, capped at 20 redacted entries) tracking startups, icon rebuild reasons, old `.ico` cleanup/locks, cache resets, and errors across Windows/Obsidian restarts.
  - Plugin directory & environment inspection: active `.ico` path length, symlink/realpath check, PNG/BMP frame breakdown, Electron `nativeImage` decode check, `data.json` vs. `.ico` timestamps, sync environment signals (Obsidian Sync, OneDrive, Git, Syncthing, etc.), Windows Explorer `iconcache_*.db` summary, and vault registry counts.
  - On-demand read-only **Windows deep check** (automatically collected when expanding Diagnostics or clicking **Copy diagnostics**): checks `.ico` NTFS attributes (e.g., cloud placeholder `Offline` / `RecallOnDataAccess`), taskbar grouping settings, Explorer start time, known taskbar customization utilities (fixed allowlist), and live HWND `SHGetPropertyStoreForWindow` + `WM_GETICON` read-back.

## [1.1.0] - 2026-12-10

### Added
- **Colorized Obsidian icons (#2):** Added an **Icon hue shift** slider (0°–359°, with live preview and quick reset) under **Obsidian default** mode to rotate the Obsidian crystal's color without tinting any top-right overlay image or badge.
- **Privacy-safe, high-signal diagnostics (#4):** Redesigned the collapsible **Diagnostics** panel so local file paths, Windows usernames, vault names, and raw relaunch commands are never included—safe to paste directly into public GitHub issues. Now reports human-readable OS edition & feature update (e.g. `Windows 11 Home (25H2, build 10.0.26200)` + arch), Obsidian/Electron/Chrome versions, DPI scale & Win32 bridge status (`handle`, `setIcon`, `applyMode`), redacted vault path traits (`local`/`unc`, `ascii`/`non-ascii`, `spaces`, cloud-sync folder detection, length), applied vs. detected window counts, redacted `AppUserModelID` pattern & revision, `.ico` validity/size/frame breakdown, icon spec sync status, badge text source & length metadata, base icon extraction source, and refresh queue telemetry (`runs`, `lastTrigger`, `busy`, `queued`, `lastDuration`).

### Fixed
- **Version badge after hot-reload:** Embed the bundled plugin version and `minAppVersion` at build time so the settings header and diagnostics always reflect the running `main.js` version even when Obsidian reloads the plugin without a full restart.

## [1.0.1] - 2026-12-10

### Fixed
- **Windows 11 blank taskbar icon cache bug (#1):** Include a deterministic icon identifier (`i<hash>` or `def`) in `AppUserModelID` so changing icons allocates a fresh Windows Explorer taskbar cache slot instead of reusing a poisoned blank-icon cache entry.
- **Pinned shortcut `.ico` invalidation on Re-apply / Windows Update (#3):** Switch managed `.ico` filenames to pure content hashes (`vault-icon-<hash8>.ico`) without random timestamp nonces, reuse identical `.ico` files in place, and defer deleting superseded `.ico` files until *after* Windows applies the new icon.
- **Settings refresh queue & badge text persistence (#4):** Track an icon specification hash so stale `.ico` files always rebuild when badge text or appearance changes; add timeouts to Canvas/Electron icon operations and a 15-second watchdog on `refreshTaskbar()` so an in-flight call can never lock out future updates; flush pending text edits immediately on `blur`, `Enter`, settings close, and **Re-apply**.

### Added
- **Fix blank taskbar icon** setting button and **Reset Windows taskbar icon cache** command to bump the `AppUserModelID` revision on demand if Windows Explorer ever corrupts a cached slot again.

## [1.0.0] - 2026-12-02

### Added
- Per-vault Windows taskbar separation via native `AppUserModelID` (`obsidian.vault.<slug>-<hash8>`), supporting CJK/Unicode and duplicate vault names safely.
- Native pin-to-taskbar relaunch command (`obsidian://open?vault=...`) that reopens the exact vault and docks back into the same taskbar slot.
- Three icon modes in **Settings → Taskbar Vaults**:
  - **Auto badge**: automatic monogram/CJK/emoji badge generator with 10 preset colors, custom color pickers, and rounded-square or circle shapes.
  - **Custom image**: click or drag-and-drop `.ico`, `.png`, `.jpg`, `.webp`, or `.svg`, with built-in multi-resolution PNG-in-ICO encoder and self-contained storage inside the vault's plugin directory.
  - **Obsidian default**: split taskbar group while keeping the standard Obsidian icon.
- Pop-out window grouping toggle so detached tabs inherit their vault's taskbar group and icon.
- Live dual-size icon preview (64px + 24px taskbar scale), plugin version badge, and collapsible Win32 diagnostics panel.
- Built-in UI localization (`Auto`, English, 简体中文, 繁體中文) with instant switching in settings.
- Command Palette actions (`Re-apply taskbar identity` and `Pick custom taskbar icon`).
- Automated GitHub Release workflow and `npm version` sync for `manifest.json` and `versions.json`.
