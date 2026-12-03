# Taskbar Vaults

**English** · [简体中文](./README.zh-Hans.md) · [繁體中文](./README.zh-Hant.md)

Give every Obsidian vault its own Windows taskbar icon, separate taskbar group, and pin-to-taskbar shortcut — just like separate Chrome profiles, without installing Windhawk or running any background helper.

![Taskbar Vaults demo](./assets/taskbar-vaults-demo.gif)

---

## Why I built this

If you keep two or three Obsidian vaults open on Windows (say, one for work, one for personal notes, and one for a project), Windows stacks all of them under the exact same purple Obsidian icon. Every Alt-Tab or click turns into a guessing game, and pinning Obsidian to the taskbar only reopens whatever vault you last touched.

Windows already has a clean, built-in way for apps to behave like separate programs on the taskbar (`AppUserModelID` + relaunch properties). This plugin wires Obsidian's Electron window straight into those native Win32 properties — per vault, with zero external tools.

## What it does

- **Works out of the box** — Enable the plugin in a vault and it splits out immediately with a clean, auto-generated monogram badge so your vaults look distinct right away.
- **Easy icon customization** — Open **Settings → Taskbar Vaults** to:
  - Customize the **Auto badge** (letters, CJK characters, or emoji, preset color swatches or any hex color, rounded square or circle).
  - Use a **Custom image** by clicking or dragging in any `.ico`, `.png`, `.jpg`, `.webp`, or `.svg` file. Non-ICO images are converted to multi-resolution `.ico` right inside Obsidian and saved inside the vault's plugin folder, so cleaning out your Downloads folder won't break pinned icons.
  - Keep the **Obsidian default** icon — either pure default, or with a transparent **top-right corner overlay** (custom image or badge) layered over the Obsidian crystal so your vaults stay recognizable at a glance.
- **Pin to taskbar & direct relaunch** — Right-click a vault's taskbar icon and pick **Pin to taskbar**. Even after closing every Obsidian window, clicking that pinned icon launches straight into that specific vault and docks back into the same taskbar slot.
- **Pop-out windows stay grouped** — Detached tab windows automatically inherit their parent vault's taskbar group and icon (optional toggle in settings).
- **Safe with non-ASCII & duplicate vault names** — Works reliably with Chinese, Japanese, Korean, spaces, and special characters, and hashes the vault path so two vaults named `Notes` in different folders never collide.
- **Windows-only, safe to sync** — On macOS and Linux, the plugin stays quietly inactive without errors, so syncing your `.obsidian` folder across machines won't break anything.

## Quick start

1. Install and enable **Taskbar Vaults** in each vault you want separated.
2. Open **Settings → Taskbar Vaults** to pick a badge color, type a short label/emoji, or drop in your own icon image.
3. *(Optional)* Right-click the vault's new icon on the Windows taskbar and choose **Pin to taskbar**.

> **Changing an already-pinned icon?**  
> Windows caches shortcut icons aggressively on pinned taskbar items. After switching icons in settings, the running window updates right away; to update the pinned shortcut too, simply **Unpin from taskbar** and **Pin to taskbar** again.

## Command palette

- `Taskbar Vaults: Re-apply taskbar identity` — Rebuilds the active `.ico` and re-applies Win32 taskbar properties to all open windows of the current vault.
- `Taskbar Vaults: Pick custom taskbar icon` — Opens the file picker directly to swap the current vault's icon.

## Privacy & local-only design

- Zero network requests, zero telemetry, zero native binaries.
- Everything runs locally inside Obsidian's desktop Electron renderer and only touches the current vault's `.obsidian/plugins/taskbar-vaults/` folder.
- Disabling or unloading the plugin cleanly resets the window's `AppUserModelID` back to `obsidian`.

## Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest GitHub Release.
2. Copy them into `<YourVault>/.obsidian/plugins/taskbar-vaults/`.
3. Restart Obsidian (or reload plugins) and enable **Taskbar Vaults** in **Settings → Community plugins**.

## Building from source

Requires Node.js 20+ on Windows (building works on any OS; taskbar verification requires Windows 10/11).

```bash
npm install
npm test
npm run build
```

To copy a local build directly into a test vault:

```bash
node scripts/deploy-local.mjs --vault "C:\Vaults\Alpha" --enable
```

To inspect live Win32 `AppUserModelID` and relaunch properties written to open Obsidian windows on Windows:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify-win32.ps1
```

## Acknowledgements

- Thanks for the community support: https://linux.do

## License

[MIT](./LICENSE)
