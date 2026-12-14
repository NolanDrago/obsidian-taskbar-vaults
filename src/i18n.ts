import type { LanguageSetting, ResolvedLocale } from "./types.ts";

export interface Messages {
  // Header & language selector
  versionTooltip: (version: string, minAppVersion: string) => string;
  languageAriaLabel: string;
  languageAuto: string;
  languageEn: string;
  languageZhHans: string;
  languageZhHant: string;

  // Platform banner
  platformBannerTitle: string;
  platformBannerBody: (platform: string) => string;

  // Preview card & statuses
  iconTileTooltip: string;
  iconTileChange: string;
  iconPlaceholderObsidian: string;
  iconPlaceholderNone: string;
  statusWindowsOnly: string;
  statusDisabled: string;
  statusError: string;
  statusActive: (count: number) => string;
  statusPending: string;
  btnReapply: string;

  // General toggles
  enableName: string;
  enableDesc: string;
  popoutsName: string;
  popoutsDesc: string;

  // Mode & layout section
  sectionIconHeading: string;
  modeAutoTitle: string;
  modeAutoDesc: string;
  modeCustomTitle: string;
  modeCustomDesc: string;
  modeDefaultTitle: string;
  modeDefaultDesc: string;
  obsidianOverlayName: string;
  obsidianOverlayDesc: string;
  overlayNone: string;
  overlayCustomImage: string;
  overlayAutoBadge: string;
  obsidianHueName: string;
  obsidianHueDesc: string;
  obsidianHueReset: string;

  // Auto badge controls
  badgeTextName: string;
  badgeTextDesc: string;
  badgeBgName: string;
  badgeBgDesc: string;
  badgeFgName: string;
  badgeFgDesc: string;
  badgeShapeName: string;
  badgeShapeDesc: string;
  shapeRounded: string;
  shapeCircle: string;

  // Custom image controls
  dropzoneCurrent: (filename: string) => string;
  dropzoneEmpty: string;
  dropzoneSub: string;
  btnReplaceImage: string;
  btnChooseImage: string;
  btnRemoveCustom: string;
  imageFitName: string;
  imageFitDesc: string;
  fitContain: string;
  fitCover: string;

  // Label, pinning, reset
  sectionLabelHeading: string;
  displayNameName: string;
  displayNameDesc: string;
  pinningTipTitle: string;
  pinningTipBody: string;
  resetCacheName: string;
  resetCacheDesc: string;
  btnResetCache: string;
  resetName: string;
  resetDesc: string;
  btnResetDefaults: string;

  // Diagnostics
  diagSummary: string;
  diagPrivacyNote: string;
  btnCopyDiag: string;
  btnCopyingDiag: string;
  btnRunDeepProbe: string;
  btnRunningDeepProbe: string;
  noticeDiagCopied: string;
  noticeDeepProbeDone: string;

  // Commands & notices
  cmdReapply: string;
  cmdPickIcon: string;
  cmdResetCache: string;
  noticeWindowsOnly: string;
  noticeDisabled: string;
  noticeApplied: (displayName: string) => string;
  noticeCacheReset: string;
  noticeFailed: (err: string) => string;
  noticeError: (err: string) => string;
  errInvalidIco: string;
  errNoVaultPath: string;
}

export function detectObsidianLocale(): string {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const stored = window.localStorage.getItem("language");
      if (stored && stored.trim()) {
        return stored.trim();
      }
    }
  } catch {
    // Ignore storage access errors
  }

  try {
    if (typeof navigator !== "undefined" && navigator.language) {
      return navigator.language;
    }
  } catch {
    // Ignore navigator access errors
  }

  return "en";
}

export function resolveLocale(
  setting: LanguageSetting | undefined,
  detectedRaw?: string,
): ResolvedLocale {
  if (setting === "en" || setting === "zh-Hans" || setting === "zh-Hant") {
    return setting;
  }

  const raw = (detectedRaw ?? detectObsidianLocale()).trim().toLowerCase().replace(/_/g, "-");
  if (raw.startsWith("zh")) {
    if (
      raw.includes("hant") ||
      raw.includes("tw") ||
      raw.includes("hk") ||
      raw.includes("mo")
    ) {
      return "zh-Hant";
    }
    return "zh-Hans";
  }

  return "en";
}

const EN_MESSAGES: Messages = {
  versionTooltip: (v, min) => `Installed version ${v} (min Obsidian ${min})`,
  languageAriaLabel: "Interface language",
  languageAuto: "Auto (Obsidian)",
  languageEn: "English",
  languageZhHans: "简体中文",
  languageZhHant: "繁體中文",

  platformBannerTitle: "Windows only: ",
  platformBannerBody: (p) =>
    `Taskbar Vaults relies on Windows AppUserModelID APIs and stays inactive on ${p}. Your settings remain safely stored if you sync this vault to a Windows PC.`,

  iconTileTooltip: "Click or drop an image (.ico, .png, .jpg, .webp, .svg) to change icon",
  iconTileChange: "Change",
  iconPlaceholderObsidian: "Obsidian",
  iconPlaceholderNone: "No icon",
  statusWindowsOnly: "Windows only",
  statusDisabled: "Disabled",
  statusError: "Error",
  statusActive: (n) => `Active · ${n} win`,
  statusPending: "Pending",
  btnReapply: "Re-apply",

  enableName: "Enable taskbar separation",
  enableDesc: "Give this vault its own Windows taskbar group and relaunch shortcut.",
  popoutsName: "Group pop-out windows",
  popoutsDesc: "Keep detached tab windows from this vault under the same taskbar icon.",

  sectionIconHeading: "Taskbar icon",
  modeAutoTitle: "Auto badge",
  modeAutoDesc: "Clean monogram or emoji icon generated automatically.",
  modeCustomTitle: "Custom image",
  modeCustomDesc: "Use any .ico, .png, .jpg, .webp, or .svg file.",
  modeDefaultTitle: "Obsidian default",
  modeDefaultDesc: "Keep the Obsidian icon, with optional color tinting and top-right overlay.",
  obsidianOverlayName: "Top-right overlay",
  obsidianOverlayDesc: "Overlay a custom image or badge transparently on the top-right corner of the Obsidian icon.",
  overlayNone: "None",
  overlayCustomImage: "Custom image",
  overlayAutoBadge: "Badge",
  obsidianHueName: "Icon hue shift",
  obsidianHueDesc: "Rotate the Obsidian crystal's color (0°–359°) without tinting any top-right overlay.",
  obsidianHueReset: "Reset",

  badgeTextName: "Badge text",
  badgeTextDesc: "1–2 letters, a CJK character, or a single emoji. Leave empty to derive automatically.",
  badgeBgName: "Badge background color",
  badgeBgDesc: "Pick a preset swatch or choose any custom color.",
  badgeFgName: "Badge text color",
  badgeFgDesc: "Foreground color for the badge label.",
  badgeShapeName: "Badge shape",
  badgeShapeDesc: "Choose between a rounded square or circular badge.",
  shapeRounded: "Rounded square",
  shapeCircle: "Circle",

  dropzoneCurrent: (f) => `Current icon: ${f}`,
  dropzoneEmpty: "Drag & drop an image here, or choose a file",
  dropzoneSub: "Supports .ico, .png, .jpg, .webp, and .svg. Saved inside this vault's plugin folder so pinned icons never break.",
  btnReplaceImage: "Replace image...",
  btnChooseImage: "Choose image...",
  btnRemoveCustom: "Remove custom image",
  imageFitName: "Image framing",
  imageFitDesc: "How non-square images are fitted into the square .ico icon.",
  fitContain: "Fit inside (keep full image)",
  fitCover: "Fill square (crop edges)",

  sectionLabelHeading: "Label and pinning",
  displayNameName: "Taskbar display name",
  displayNameDesc: "Label shown on the taskbar tooltip and pinned shortcut. Leave empty to use the vault name.",
  pinningTipTitle: "Pinning tip: ",
  pinningTipBody:
    "Right-click this vault's icon on the Windows taskbar and select \"Pin to taskbar\". Clicking it later opens this exact vault directly. If you change the icon after pinning, unpin and pin it again so Windows refreshes its shortcut cache.",
  resetCacheName: "Fix blank taskbar icon",
  resetCacheDesc:
    "Assign a fresh Windows AppUserModelID slot to bypass a corrupted Explorer icon cache. Unpin and pin this vault again afterward if it was pinned.",
  btnResetCache: "Reset icon cache",
  resetName: "Reset settings",
  resetDesc: "Restore the default auto-generated badge and taskbar preferences for this vault.",
  btnResetDefaults: "Reset defaults",

  diagSummary: "Diagnostics (privacy-safe)",
  diagPrivacyNote: "Local file paths, usernames, and vault names are omitted—safe to paste directly into GitHub issues.",
  btnCopyDiag: "Copy diagnostics",
  btnCopyingDiag: "Collecting...",
  btnRunDeepProbe: "Re-run Windows check",
  btnRunningDeepProbe: "Checking...",
  noticeDiagCopied: "Diagnostics copied to clipboard.",
  noticeDeepProbeDone: "Windows deep check updated.",

  cmdReapply: "Re-apply taskbar identity",
  cmdPickIcon: "Pick custom taskbar icon",
  cmdResetCache: "Reset Windows taskbar icon cache",
  noticeWindowsOnly: "Taskbar Vaults is only active on Windows.",
  noticeDisabled: "Taskbar Vaults disabled: restored default Obsidian grouping.",
  noticeApplied: (name) => `Taskbar Vaults applied (${name}).`,
  noticeCacheReset: "Taskbar icon cache reset. Unpin and re-pin this vault if it was pinned.",
  noticeFailed: (err) => `Taskbar Vaults failed: ${err || "unknown error"}`,
  noticeError: (err) => `Taskbar Vaults error: ${err}`,
  errInvalidIco: "The selected .ico file appears corrupted or invalid.",
  errNoVaultPath: "Unable to resolve local vault filesystem path.",
};

const ZH_HANS_MESSAGES: Messages = {
  versionTooltip: (v, min) => `当前版本 ${v}（最低支持 Obsidian ${min}）`,
  languageAriaLabel: "界面语言",
  languageAuto: "跟随 Obsidian",
  languageEn: "English",
  languageZhHans: "简体中文",
  languageZhHant: "繁體中文",

  platformBannerTitle: "仅限 Windows：",
  platformBannerBody: (p) =>
    `Taskbar Vaults 依赖 Windows 原生 AppUserModelID 接口，在 ${p} 上会自动保持静默。跨设备同步此仓库不会影响已保存的配置。`,

  iconTileTooltip: "点击或拖入图片（.ico / .png / .jpg / .webp / .svg）更换图标",
  iconTileChange: "更换",
  iconPlaceholderObsidian: "Obsidian",
  iconPlaceholderNone: "无图标",
  statusWindowsOnly: "仅限 Windows",
  statusDisabled: "已停用",
  statusError: "异常",
  statusActive: (n) => `已生效 · ${n} 个窗口`,
  statusPending: "待生效",
  btnReapply: "重新应用",

  enableName: "启用任务栏独立分组",
  enableDesc: "让当前仓库拥有独立的 Windows 任务栏分组与固定重开快捷方式。",
  popoutsName: "归组独立弹窗",
  popoutsDesc: "将本仓库拖出的独立标签窗口归入同一个任务栏图标下。",

  sectionIconHeading: "任务栏图标",
  modeAutoTitle: "自动徽章",
  modeAutoDesc: "自动生成清爽的字母、汉字或 Emoji 徽章图标。",
  modeCustomTitle: "自定义图片",
  modeCustomDesc: "使用任意 .ico、.png、.jpg、.webp 或 .svg 文件。",
  modeDefaultTitle: "Obsidian 默认",
  modeDefaultDesc: "保留原版 Obsidian 图标，支持色相调色与右上角叠加。",
  obsidianOverlayName: "右上角叠加",
  obsidianOverlayDesc: "在 Obsidian 紫晶图标的右上角纯透明叠加自定义图片或徽章。",
  overlayNone: "无（纯原版）",
  overlayCustomImage: "自定义图片",
  overlayAutoBadge: "徽章",
  obsidianHueName: "图标色相旋转",
  obsidianHueDesc: "旋转 Obsidian 紫晶底图的色相（0°–359°），不影响右上角叠加图案。",
  obsidianHueReset: "重置",

  badgeTextName: "徽章文字",
  badgeTextDesc: "支持 1–2 个字母、单个汉字或 Emoji，留空则根据仓库名自动生成。",
  badgeBgName: "徽章背景色",
  badgeBgDesc: "点选预设配色，或用右侧取色器自选颜色。",
  badgeFgName: "徽章文字颜色",
  badgeFgDesc: "徽章文字的前景颜色。",
  badgeShapeName: "徽章形状",
  badgeShapeDesc: "选择圆角方形或圆形徽章。",
  shapeRounded: "圆角方形",
  shapeCircle: "圆形",

  dropzoneCurrent: (f) => `当前图片：${f}`,
  dropzoneEmpty: "拖放图片到这里，或点击选择文件",
  dropzoneSub: "支持 .ico、.png、.jpg、.webp 和 .svg。图标会保存在本仓库插件目录内，清空下载文件夹也不会破图。",
  btnReplaceImage: "更换图片…",
  btnChooseImage: "选择图片…",
  btnRemoveCustom: "移除自定义图片",
  imageFitName: "图片适配方式",
  imageFitDesc: "非正方形图片转成方形 .ico 图标时的缩放方式。",
  fitContain: "完整适应（保留整张图）",
  fitCover: "填满方形（裁剪边缘）",

  sectionLabelHeading: "名称与固定到任务栏",
  displayNameName: "任务栏显示名称",
  displayNameDesc: "任务栏悬停提示及固定快捷方式的名称，留空则默认使用仓库名。",
  pinningTipTitle: "固定提示：",
  pinningTipBody:
    "右键任务栏上本仓库的图标并选择「固定到任务栏」，之后点击即可直达该仓库。如果固定后再换新图标，请先取消固定再重新固定，以刷新 Windows 快捷方式缓存。",
  resetCacheName: "修复任务栏空白图标",
  resetCacheDesc:
    "为当前仓库分配新的 Windows AppUserModelID 以绕过损坏的资源管理器图标缓存。如已固定到任务栏，请在重置后取消固定再重新固定。",
  btnResetCache: "重置图标缓存",
  resetName: "重置设置",
  resetDesc: "清除自定义图片并恢复本仓库的默认徽章与任务栏设置。",
  btnResetDefaults: "恢复默认",

  diagSummary: "诊断信息（已脱敏）",
  diagPrivacyNote: "已省略本机路径、用户名和仓库名称，可直接安全粘贴到 GitHub Issue。",
  btnCopyDiag: "复制诊断信息",
  btnCopyingDiag: "采集中…",
  btnRunDeepProbe: "重新执行 Windows 深度检查",
  btnRunningDeepProbe: "检查中…",
  noticeDiagCopied: "已复制诊断信息到剪贴板。",
  noticeDeepProbeDone: "Windows 深度检查已更新。",

  cmdReapply: "重新应用任务栏分组与图标",
  cmdPickIcon: "选择自定义任务栏图标",
  cmdResetCache: "重置 Windows 任务栏图标缓存",
  noticeWindowsOnly: "Taskbar Vaults 仅在 Windows 平台生效。",
  noticeDisabled: "已停用 Taskbar Vaults：已恢复默认 Obsidian 分组。",
  noticeApplied: (name) => `已应用任务栏设置（${name}）。`,
  noticeCacheReset: "已重置任务栏图标缓存。如之前已固定，请取消固定后重新固定。",
  noticeFailed: (err) => `应用失败：${err || "未知错误"}`,
  noticeError: (err) => `Taskbar Vaults 错误：${err}`,
  errInvalidIco: "所选 .ico 文件格式无效或已损坏。",
  errNoVaultPath: "无法解析当前仓库的本地路径。",
};

const ZH_HANT_MESSAGES: Messages = {
  versionTooltip: (v, min) => `目前版本 ${v}（最低支援 Obsidian ${min}）`,
  languageAriaLabel: "介面語言",
  languageAuto: "跟隨 Obsidian",
  languageEn: "English",
  languageZhHans: "简体中文",
  languageZhHant: "繁體中文",

  platformBannerTitle: "僅限 Windows：",
  platformBannerBody: (p) =>
    `Taskbar Vaults 依賴 Windows 原生 AppUserModelID 介面，在 ${p} 上會自動保持靜默。跨裝置同步此資料庫不會影響已儲存的設定。`,

  iconTileTooltip: "點擊或拖入圖片（.ico / .png / .jpg / .webp / .svg）更換圖示",
  iconTileChange: "更換",
  iconPlaceholderObsidian: "Obsidian",
  iconPlaceholderNone: "無圖示",
  statusWindowsOnly: "僅限 Windows",
  statusDisabled: "已停用",
  statusError: "異常",
  statusActive: (n) => `已生效 · ${n} 個視窗`,
  statusPending: "待生效",
  btnReapply: "重新套用",

  enableName: "啟用工作列獨立分組",
  enableDesc: "讓目前 Vault 擁有獨立的 Windows 工作列分組與釘選重開捷徑。",
  popoutsName: "歸組獨立子視窗",
  popoutsDesc: "將本 Vault 拖出的獨立分頁視窗歸入同一個工作列圖示下。",

  sectionIconHeading: "工作列圖示",
  modeAutoTitle: "自動徽章",
  modeAutoDesc: "自動產生簡潔的字母、中文字或 Emoji 徽章圖示。",
  modeCustomTitle: "自訂圖片",
  modeCustomDesc: "使用任意 .ico、.png、.jpg、.webp 或 .svg 檔案。",
  modeDefaultTitle: "Obsidian 預設",
  modeDefaultDesc: "保留 Obsidian 圖示，可選擇色相調色及右上角疊加圖片或徽章。",
  obsidianOverlayName: "右上角疊加",
  obsidianOverlayDesc: "在 Obsidian 紫晶圖示的右上角純透明疊加自訂圖片或徽章。",
  overlayNone: "無（純原版）",
  overlayCustomImage: "自訂圖片",
  overlayAutoBadge: "徽章",
  obsidianHueName: "圖示色相旋轉",
  obsidianHueDesc: "旋轉 Obsidian 水晶的色相（0°–359°），不影響右上角疊加內容。",
  obsidianHueReset: "重設",

  badgeTextName: "徽章文字",
  badgeTextDesc: "支援 1–2 個字母、單個中文字或 Emoji，留空則依 Vault 名稱自動產生。",
  badgeBgName: "徽章背景色",
  badgeBgDesc: "點選預設色票，或用右側取色器自訂顏色。",
  badgeFgName: "徽章文字顏色",
  badgeFgDesc: "徽章文字的前景顏色。",
  badgeShapeName: "徽章形狀",
  badgeShapeDesc: "選擇圓角方形或圓形徽章。",
  shapeRounded: "圓角方形",
  shapeCircle: "圓形",

  dropzoneCurrent: (f) => `目前圖片：${f}`,
  dropzoneEmpty: "拖放圖片到這裡，或點擊選擇檔案",
  dropzoneSub: "支援 .ico、.png、.jpg、.webp 與 .svg。圖示會儲存在本 Vault 插件資料夾內，清空下載資料夾也不會破圖。",
  btnReplaceImage: "更換圖片…",
  btnChooseImage: "選擇圖片…",
  btnRemoveCustom: "移除自訂圖片",
  imageFitName: "圖片縮放方式",
  imageFitDesc: "非正方形圖片轉成方形 .ico 圖示時的裁切方式。",
  fitContain: "完整適應（保留整張圖）",
  fitCover: "填滿方形（裁切邊緣）",

  sectionLabelHeading: "名稱與釘選工作列",
  displayNameName: "工作列顯示名稱",
  displayNameDesc: "工作列懸停提示與釘選捷徑的名稱，留空則預設使用 Vault 名稱。",
  pinningTipTitle: "釘選提示：",
  pinningTipBody:
    "在工作列對本 Vault 的圖示按右鍵並選擇「釘選到工作列」，之後點擊即可直開此 Vault。如果釘選後再換新圖示，請先取消釘選再重新釘選，以重新整理 Windows 捷徑快取。",
  resetCacheName: "修復工作列空白圖示",
  resetCacheDesc:
    "為目前 Vault 分配新的 Windows AppUserModelID 以繞過損毀的檔案總管圖示快取。若原本已釘選到工作列，重設後請先取消釘選再重新釘選。",
  btnResetCache: "重設圖示快取",
  resetName: "重設設定",
  resetDesc: "清除自訂圖片並還原本 Vault 的預設徽章與工作列偏好。",
  btnResetDefaults: "重設為預設值",

  diagSummary: "診斷資訊（已脫敏）",
  diagPrivacyNote: "已省略本機路徑、使用者名稱與 Vault 名稱，可直接安全貼上 GitHub Issue。",
  btnCopyDiag: "複製診斷資訊",
  btnCopyingDiag: "採集中…",
  btnRunDeepProbe: "重新執行 Windows 深度檢查",
  btnRunningDeepProbe: "檢查中…",
  noticeDiagCopied: "已複製診斷資訊到剪貼簿。",
  noticeDeepProbeDone: "Windows 深度檢查已更新。",

  cmdReapply: "重新套用工作列分組與圖示",
  cmdPickIcon: "選擇自訂工作列圖示",
  cmdResetCache: "重設 Windows 工作列圖示快取",
  noticeWindowsOnly: "Taskbar Vaults 僅於 Windows 平台生效。",
  noticeDisabled: "已停用 Taskbar Vaults：已還原預設 Obsidian 分組。",
  noticeApplied: (name) => `已套用工作列設定（${name}）。`,
  noticeCacheReset: "已重設工作列圖示快取。若之前已釘選，請取消釘選後重新釘選。",
  noticeFailed: (err) => `套用失敗：${err || "未知錯誤"}`,
  noticeError: (err) => `Taskbar Vaults 錯誤：${err}`,
  errInvalidIco: "所選的 .ico 檔案格式無效或已損毀。",
  errNoVaultPath: "無法解析目前 Vault 的本機路徑。",
};

export const MESSAGES_BY_LOCALE: Record<ResolvedLocale, Messages> = {
  en: EN_MESSAGES,
  "zh-Hans": ZH_HANS_MESSAGES,
  "zh-Hant": ZH_HANT_MESSAGES,
};

export function getMessages(
  setting: LanguageSetting | undefined,
  detectedRaw?: string,
): Messages {
  return MESSAGES_BY_LOCALE[resolveLocale(setting, detectedRaw)];
}
