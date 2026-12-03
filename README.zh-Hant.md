# Taskbar Vaults

[English](./README.md) · [简体中文](./README.zh-Hans.md) · **繁體中文**

讓每個 Obsidian 資料庫（Vault）在 Windows 工作列擁有獨立圖示、獨立分組，並支援釘選到工作列一鍵重開——就像 Chrome 多個 Profile 一樣自然，完全不需要安裝 Windhawk 或任何背景常駐程式。

![Taskbar Vaults 示範](./assets/taskbar-vaults-demo.gif)

---

## 為什麼會做這個插件

在 Windows 同時開兩三個 Obsidian Vault（例如工作、個人筆記、專案規劃）時，系統會把所有視窗全部疊在同一個紫色 Obsidian 圖示下面。每次切換都要慢慢找，釘選在工作列上也只會重開上一次關閉的那個庫。

其實 Windows 本身就支援用視窗屬性（`AppUserModelID` 與重啟參數）讓同一個程式在工作列拆分成獨立項目。這個插件直接透過 Obsidian 底層 Electron 的原生介面，按 Vault 寫入對應屬性，裝好就能用，不靠任何外部工具。

## 主要功能

- **開箱即用**：在 Vault 啟用後會立刻拆出獨立工作列分組，並自動生成一枚簡潔的文字／漢字徽章圖示，不用繁瑣設定就能一眼分辨各個庫。
- **直覺好調的設定頁**：在 **設定 → Taskbar Vaults** 可以即時預覽實際工作列尺寸的效果，並自由切換三種模式：
  - **自動徽章（Auto badge）**：支援 1–2 個英文字母、單個中文字或 Emoji，內建 10 組高對比色票，也可自訂顏色與圓角／圓形外觀。
  - **自訂圖片（Custom image）**：點擊挑選或直接拖放 `.ico`、`.png`、`.jpg`、`.webp`、`.svg` 檔案。非 `.ico` 圖片會在本地自動轉成多解析度 `.ico` 並存進插件資料夾——之後清掉「下載」資料夾也不會讓釘選圖示破圖。
  - **保留 Obsidian 預設圖示**：既可以純保留原版圖示僅拆分分組，也可以在紫晶圖示的**右上角純透明疊加**自訂圖片或徽章，一眼認出對應 Vault。
- **釘選工作列並直開指定 Vault**：在工作列的 Vault 圖示按右鍵選擇 **釘選到工作列**。即使關掉所有 Obsidian 視窗，下次點一下就能直接開啟該 Vault，而且會乖乖歸位回同一格，不會彈出重複圖示。
- **獨立子視窗自動歸組**：從目前 Vault 拖出的 Pop-out 獨立分頁視窗會自動歸在同一個工作列圖示下（可在設定關閉）。
- **完整支援中文與同名 Vault**：相容中文、日文、韓文、空白與特殊符號；底層會依 Vault 路徑做穩定雜湊，不同資料夾底下的同名 Vault 也不會撞車。
- **僅於 Windows 啟用，跨平台同步無憂**：在 macOS 或 Linux 上會安靜略過、不跳錯，直接同步 `.obsidian` 設定檔也沒問題。

## 快速開始

1. 在需要分開顯示的 Vault 安裝並啟用 **Taskbar Vaults**。
2. 打開 **設定 → Taskbar Vaults**，點選喜歡的配色、改個縮寫或 Emoji，或者直接把圖片拖進設定頁。
3. *（可選）* 在 Windows 工作列的新圖示上按右鍵，選 **釘選到工作列**。

> **換了新圖示，但原本釘選在工作列的舊圖示沒變？**  
> Windows 會強力快取已釘選捷徑的圖示。設定頁換圖時，執行中的視窗會立刻更新；要讓已釘選的捷徑一併換新，只需對它按右鍵 **從工作列取消釘選**，再重新 **釘選到工作列** 即可。

## 命令面板

- `Taskbar Vaults: Re-apply taskbar identity`：重新產生目前的 `.ico` 並再次套用到此 Vault 所有已開啟視窗。
- `Taskbar Vaults: Pick custom taskbar icon`：直接打開檔案選擇器更換目前 Vault 的圖示。

## 隱私與純本地運作

- 零網路請求、零遙測追蹤、零原生二進制依賴。
- 所有圖示轉換與設定都在本地執行，只會讀寫目前 Vault 內的 `.obsidian/plugins/taskbar-vaults/` 目錄。
- 停用或卸載插件時，會自動將視窗的 `AppUserModelID` 還原為預設的 `obsidian`。

## 手動安裝

1. 到 GitHub Releases 下載最新版的 `main.js`、`manifest.json` 與 `styles.css`。
2. 放進 `<你的 Vault>/.obsidian/plugins/taskbar-vaults/` 資料夾。
3. 重開 Obsidian（或重新載入插件），在 **設定 → 社群外掛** 中啟用 **Taskbar Vaults**。

## 從原始碼建置

需要 Node.js 20+：

```bash
npm install
npm test
npm run build
```

部署到本地測試 Vault：

```bash
node scripts/deploy-local.mjs --vault "C:\Vaults\Alpha" --enable
```

在 Windows 上檢查已開啟 Obsidian 視窗的 Win32 工作列屬性：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify-win32.ps1
```

## 致謝

- 感謝社群支持：https://linux.do

## 授權條款

[MIT](./LICENSE)
