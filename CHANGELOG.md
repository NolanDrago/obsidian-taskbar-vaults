# Changelog

All notable changes to **Taskbar Vaults** will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
