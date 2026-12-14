import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendDiagnosticEvent,
  detectSyncSignals,
  inspectObsidianVaultsRegistry,
  inspectPinnedShortcuts,
  inspectPluginDirFiles,
  inspectWindowsIconCache,
  parseWindowsLnkBuffer,
  readDiagnosticHistory,
  redactAnyObsidianAppId,
  redactIconFilenameForDiagnostics,
} from "../src/diagnostics.ts";
import {
  buildAsciiSlug,
  buildIconCacheSuffix,
  buildRelaunchCommand,
  buildVaultIdentity,
  deriveDefaultBadgeColor,
  deriveDefaultBadgeText,
  describeVaultPathTraits,
  escapeWindowsQuotedArg,
  formatDiagnosticsReport,
  formatOsSummary,
  normalizeVaultPath,
  redactAppIdForDiagnostics,
  redactSensitivePaths,
} from "../src/identity.ts";
import {
  encodePngsToIco,
  extractLargestPngFromBuffer,
  icoBufferToPreviewDataUrl,
  inspectIcoBuffer,
  isValidIcoBuffer,
  normalizeHueRotate,
} from "../src/icon-codec.ts";
import {
  MESSAGES_BY_LOCALE,
  getMessages,
  resolveLocale,
} from "../src/i18n.ts";

const SYNTHETIC_EXEC = "C:\\Program Files\\Obsidian\\Obsidian.exe";

test("pure CJK vault names produce distinct, valid ASCII AppUserModelIDs", () => {
  const names = ["個人筆記", "專案規劃", "プロジェクト", "업무 노트"];
  const ids = names.map((name, idx) =>
    buildVaultIdentity(name, `C:\\Vaults\\Dir${idx}\\${name}`, SYNTHETIC_EXEC, undefined, true),
  );

  const uniqueIds = new Set(ids.map((x) => x.appId));
  assert.equal(uniqueIds.size, names.length);

  for (const id of ids) {
    assert.match(id.appId, /^obsidian\.vault\.v-[0-9a-f]{8}$/);
    assert.ok(id.appId.length <= 128);
    assert.ok(/^[\x20-\x7E]+$/.test(id.appId));
    assert.ok(!id.appId.includes(" "));
  }
});

test("same vault name in different directories produces distinct AppUserModelIDs", () => {
  const alpha = buildVaultIdentity("Notes", "C:\\Vaults\\Alpha\\Notes", SYNTHETIC_EXEC, undefined, true);
  const beta = buildVaultIdentity("Notes", "C:\\Vaults\\Beta\\Notes", SYNTHETIC_EXEC, undefined, true);

  assert.notEqual(alpha.appId, beta.appId);
  assert.equal(alpha.slug, "notes");
  assert.equal(beta.slug, "notes");
  assert.notEqual(alpha.hash8, beta.hash8);
});

test("Windows path normalization is case-insensitive and ignores trailing slashes", () => {
  const a = normalizeVaultPath("C:\\Vaults\\Alpha\\Notes\\", true);
  const b = normalizeVaultPath("c:/vaults/alpha/notes", true);
  assert.equal(a, b);
});

test("relaunchCommand safely encodes spaces, CJK, ampersands, and quotes", () => {
  const cmd = buildRelaunchCommand(
    'C:\\Program Files\\Obsidian "Beta"\\Obsidian.exe',
    "Work & 個人筆記 (2026)",
  );

  assert.ok(cmd.startsWith('"C:\\Program Files\\Obsidian \\"Beta\\"\\Obsidian.exe" '));
  assert.ok(
    cmd.endsWith('"obsidian://open?vault=Work%20%26%20%E5%80%8B%E4%BA%BA%E7%AD%86%E8%A8%98%20(2026)"'),
  );
  assert.equal(escapeWindowsQuotedArg('foo"bar\\'), 'foo\\"bar\\\\');
});

test("display name override falls back cleanly when blank or whitespace", () => {
  const fallback = buildVaultIdentity("Work & Notes", "C:\\Vaults\\Work", SYNTHETIC_EXEC, "   ", true);
  assert.equal(fallback.relaunchDisplayName, "Work & Notes");

  const custom = buildVaultIdentity("Work & Notes", "C:\\Vaults\\Work", SYNTHETIC_EXEC, "  Daily Work \n", true);
  assert.equal(custom.relaunchDisplayName, "Daily Work");
});

test("slug builder truncates long names and strips leading/trailing dashes", () => {
  const longName = "Very Long Workspace Name With Special Characters !!! 2026 Edition";
  const slug = buildAsciiSlug(longName);
  assert.ok(slug.length <= 32);
  assert.ok(!slug.startsWith("-"));
  assert.ok(!slug.endsWith("-"));
  assert.match(slug, /^[a-z0-9-]+$/);
});

test("auto badge text & color helpers handle ASCII, CJK, and emoji cleanly", () => {
  assert.equal(deriveDefaultBadgeText("Work Notes"), "WN");
  assert.equal(deriveDefaultBadgeText("Alpha"), "AL");
  assert.equal(deriveDefaultBadgeText("個人筆記"), "個");
  assert.equal(deriveDefaultBadgeText("🚀 Launch"), "🚀");

  const colorA = deriveDefaultBadgeColor("1a2b3c4d");
  const colorB = deriveDefaultBadgeColor("1a2b3c4d");
  assert.deepEqual(colorA, colorB);
  assert.match(colorA.bg, /^#[0-9a-f]{6}$/i);
});

test("encodePngsToIco produces valid ICO header, directory offsets, and preview data URL", () => {
  // Minimal fake PNG signature + payload bytes for binary layout verification
  const fakePng16 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const fakePng256 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6, 5, 4]);

  const ico = encodePngsToIco([
    { size: 16, png: fakePng16 },
    { size: 256, png: fakePng256 },
  ]);

  assert.equal(isValidIcoBuffer(ico), true);

  const view = new DataView(ico.buffer, ico.byteOffset, ico.byteLength);
  assert.equal(view.getUint16(0, true), 0); // reserved
  assert.equal(view.getUint16(2, true), 1); // type = ICO
  assert.equal(view.getUint16(4, true), 2); // count = 2

  // Entry 0: 16x16
  assert.equal(view.getUint8(6), 16);
  assert.equal(view.getUint8(7), 16);
  assert.equal(view.getUint32(6 + 8, true), fakePng16.byteLength);
  assert.equal(view.getUint32(6 + 12, true), 6 + 32);

  // Entry 1: 256x256 encoded as 0 in ICONDIRENTRY
  assert.equal(view.getUint8(22), 0);
  assert.equal(view.getUint8(23), 0);
  assert.equal(view.getUint32(22 + 8, true), fakePng256.byteLength);
  assert.equal(view.getUint32(22 + 12, true), 6 + 32 + fakePng16.byteLength);

  // Preview prefers highest-res PNG entry
  const preview = icoBufferToPreviewDataUrl(ico);
  assert.ok(preview?.startsWith("data:image/png;base64,"));
});

test("isValidIcoBuffer rejects invalid or truncated buffers", () => {
  assert.equal(isValidIcoBuffer(new Uint8Array([])), false);
  assert.equal(isValidIcoBuffer(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])), false);

  // Header claims 1 image with out-of-bounds offset
  const bad = new Uint8Array(22);
  const view = new DataView(bad.buffer);
  view.setUint16(2, 1, true);
  view.setUint16(4, 1, true);
  view.setUint32(6 + 8, 100, true);
  view.setUint32(6 + 12, 22, true);
  assert.equal(isValidIcoBuffer(bad), false);
});

test("resolveLocale handles explicit overrides and Obsidian language codes", () => {
  assert.equal(resolveLocale("en", "zh-TW"), "en");
  assert.equal(resolveLocale("zh-Hans", "en-US"), "zh-Hans");
  assert.equal(resolveLocale("zh-Hant", "zh-CN"), "zh-Hant");

  assert.equal(resolveLocale("auto", "zh-TW"), "zh-Hant");
  assert.equal(resolveLocale("auto", "zh-HK"), "zh-Hant");
  assert.equal(resolveLocale("auto", "zh-Hant"), "zh-Hant");
  assert.equal(resolveLocale("auto", "zh_MO"), "zh-Hant");

  assert.equal(resolveLocale("auto", "zh"), "zh-Hans");
  assert.equal(resolveLocale("auto", "zh-CN"), "zh-Hans");
  assert.equal(resolveLocale("auto", "zh-Hans"), "zh-Hans");
  assert.equal(resolveLocale("auto", "zh-SG"), "zh-Hans");

  assert.equal(resolveLocale("auto", "en"), "en");
  assert.equal(resolveLocale("auto", "ja-JP"), "en");
});

test("all locale dictionaries define identical message keys", () => {
  const enKeys = Object.keys(MESSAGES_BY_LOCALE.en).sort();
  const hansKeys = Object.keys(MESSAGES_BY_LOCALE["zh-Hans"]).sort();
  const hantKeys = Object.keys(MESSAGES_BY_LOCALE["zh-Hant"]).sort();

  assert.deepEqual(hansKeys, enKeys);
  assert.deepEqual(hantKeys, enKeys);

  assert.equal(getMessages("zh-Hans").obsidianOverlayName, "右上角叠加");
  assert.equal(getMessages("zh-Hant").obsidianOverlayName, "右上角疊加");
  assert.equal(getMessages("en").obsidianOverlayName, "Top-right overlay");
});

function buildMinimalSyntheticPng(width, height) {
  // 8-byte PNG signature + 25-byte IHDR chunk + 12-byte IEND chunk
  const buf = new Uint8Array(8 + 25 + 12);
  const view = new DataView(buf.buffer);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR chunk
  view.setUint32(8, 13, false);
  buf.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  // IEND chunk
  view.setUint32(33, 0, false);
  buf.set([0x49, 0x45, 0x4e, 0x44], 37);
  return buf;
}

test("extractLargestPngFromBuffer extracts the highest-resolution embedded PNG cleanly", () => {
  const smallPng = buildMinimalSyntheticPng(32, 32);
  const largePng = buildMinimalSyntheticPng(256, 256);
  const noiseA = new Uint8Array([0x00, 0x11, 0x22, 0x33]);
  const noiseB = new Uint8Array([0xff, 0xfe, 0x89, 0x50, 0x4e, 0x47]); // truncated decoy

  const combined = new Uint8Array(
    noiseA.length + smallPng.length + noiseB.length + largePng.length + 4,
  );
  let off = 0;
  combined.set(noiseA, off);
  off += noiseA.length;
  combined.set(smallPng, off);
  off += smallPng.length;
  combined.set(noiseB, off);
  off += noiseB.length;
  combined.set(largePng, off);

  const extracted = extractLargestPngFromBuffer(combined);
  assert.ok(extracted);
  assert.equal(extracted.byteLength, largePng.byteLength);
  const view = new DataView(extracted.buffer, extracted.byteOffset, extracted.byteLength);
  assert.equal(view.getUint32(16, false), 256);
  assert.equal(view.getUint32(20, false), 256);

  assert.equal(extractLargestPngFromBuffer(new Uint8Array([1, 2, 3, 4])), null);
});

test("buildIconCacheSuffix rotates AppUserModelID cleanly per icon file, default mode, and cache revision", () => {
  assert.equal(buildIconCacheSuffix("vault-icon-a1b2c3d4.ico", false, 0), "ia1b2c3d4");
  assert.equal(buildIconCacheSuffix("vault-icon-a1b2c3d4-9z8y.ico", false, 0), "ia1b2c3d4-9z8y");
  assert.equal(buildIconCacheSuffix("vault-icon-a1b2c3d4.ico", false, 2), "ia1b2c3d4.r2");
  assert.equal(buildIconCacheSuffix("vault-icon-a1b2c3d4.ico", true, 0), "def");
  assert.equal(buildIconCacheSuffix("", true, 3), "def.r3");
  assert.equal(buildIconCacheSuffix("", false, 0), "");

  const idA = buildVaultIdentity(
    "Diary",
    "C:\\Vaults\\Diary",
    SYNTHETIC_EXEC,
    undefined,
    true,
    buildIconCacheSuffix("vault-icon-1111aaaa.ico", false, 0),
  );
  const idB = buildVaultIdentity(
    "Diary",
    "C:\\Vaults\\Diary",
    SYNTHETIC_EXEC,
    undefined,
    true,
    buildIconCacheSuffix("vault-icon-2222bbbb.ico", false, 0),
  );
  const idDef = buildVaultIdentity(
    "Diary",
    "C:\\Vaults\\Diary",
    SYNTHETIC_EXEC,
    undefined,
    true,
    buildIconCacheSuffix("vault-icon-2222bbbb.ico", true, 0),
  );

  assert.notEqual(idA.appId, idB.appId);
  assert.notEqual(idB.appId, idDef.appId);
  assert.equal(idA.hash8, idB.hash8);
  assert.equal(idB.hash8, idDef.hash8);
  assert.ok(idA.appId.endsWith(".i1111aaaa"));
  assert.ok(idDef.appId.endsWith(".def"));
  assert.ok(idA.appId.length <= 128);
});

test("normalizeHueRotate wraps degrees cleanly into 0..359", () => {
  assert.equal(normalizeHueRotate(0), 0);
  assert.equal(normalizeHueRotate(360), 0);
  assert.equal(normalizeHueRotate(-30), 330);
  assert.equal(normalizeHueRotate(405.4), 45);
  assert.equal(normalizeHueRotate(Number.NaN), 0);
  assert.equal(normalizeHueRotate(undefined), 0);
});

test("inspectIcoBuffer reports frame count and sorted dimensions", () => {
  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
  const ico = encodePngsToIco([
    { size: 256, png: fakePng },
    { size: 16, png: fakePng },
    { size: 48, png: fakePng },
  ]);
  const info = inspectIcoBuffer(ico);
  assert.equal(info.valid, true);
  assert.equal(info.frameCount, 3);
  assert.deepEqual(info.sizes, [16, 48, 256]);

  const invalid = inspectIcoBuffer(new Uint8Array([1, 2, 3]));
  assert.equal(invalid.valid, false);
  assert.equal(invalid.frameCount, 0);
});

test("diagnostics redaction strips vault names, local paths, and usernames", () => {
  const id = buildVaultIdentity(
    "My Secret Diary",
    "C:\\Users\\Alice\\Documents\\My Secret Diary",
    SYNTHETIC_EXEC,
    "Personal Journal",
    true,
    buildIconCacheSuffix("vault-icon-deadbeef.ico", false, 1),
  );

  const redactedId = redactAppIdForDiagnostics(id.appId, id.hash8);
  assert.equal(redactedId, `obsidian.vault.<vault>-${id.hash8}.ideadbeef.r1`);
  assert.ok(!redactedId.includes("secret"));
  assert.ok(!redactedId.includes("diary"));

  const scrubbedErr = redactSensitivePaths(
    'Failed reading C:\\Users\\Alice\\Vaults\\Diary\\vault-icon.ico for obsidian://open?vault=My%20Secret%20Diary',
  );
  assert.ok(!scrubbedErr.includes("Alice"));
  assert.ok(!scrubbedErr.includes("Secret"));
  assert.ok(scrubbedErr.includes("<path>"));
  assert.ok(scrubbedErr.includes("obsidian://open?vault=<redacted>"));

  const osDisplay = formatOsSummary("win32", "Windows 11 Home", "10.0.26200");
  assert.equal(osDisplay, "Windows 11 Home (25H2, build 10.0.26200)");
  assert.equal(formatOsSummary("win32", "", "10.0.22631"), "Windows 11 (23H2, build 10.0.22631)");
  assert.equal(formatOsSummary("win32", "", "10.0.19045"), "Windows 10 (22H2, build 10.0.19045)");

  const pathTraits = describeVaultPathTraits("C:\\Users\\Alice\\OneDrive\\個人筆記 Vault");
  assert.ok(pathTraits.includes("local"));
  assert.ok(pathTraits.includes("non-ascii"));
  assert.ok(pathTraits.includes("spaces"));
  assert.ok(pathTraits.includes("onedrive"));
  assert.ok(!pathTraits.includes("Alice"));
  assert.ok(!pathTraits.includes("個人筆記"));

  const report = formatDiagnosticsReport({
    pluginVersion: "1.1.0",
    minAppVersion: "1.4.0",
    obsidianVersion: "1.15.1",
    electronVersion: "35.0.0",
    chromiumVersion: "134.0.0.0",
    platform: "win32",
    arch: "x64",
    osRelease: "10.0.26200",
    osVersion: "Windows 11 Home",
    osDisplay,
    dpiScalePercent: 125,
    supported: true,
    enabled: true,
    applied: true,
    applyToPopouts: true,
    appliedWindowCount: 2,
    detectedWindowCount: 2,
    windowHandleSource: "electronWindow",
    hasSetIcon: true,
    lastApplyMode: "direct",
    appIdRedacted: redactedId,
    appIdLength: id.appId.length,
    appIdRevision: 1,
    displayNameMode: "custom",
    relaunchExecExists: true,
    relaunchCommandValid: true,
    vaultPathTraits: pathTraits,
    iconMode: "obsidian-default",
    obsidianOverlay: "auto-badge",
    obsidianHueRotate: 140,
    iconPlanKind: "auto-badge",
    iconFileLabel: "vault-icon-deadbeef.ico",
    iconExists: true,
    iconValidIco: true,
    iconSizeBytes: 24000,
    iconFrameSummary: "7 (16..256px)",
    iconNativeImage: "ok (256x256)",
    iconSpecInSync: true,
    savedSpecHash: "a1b2c3d4e5f6",
    computedSpecHash: "a1b2c3d4e5f6",
    badgeTextSource: "custom",
    badgeConfiguredLen: 1,
    badgeEffectiveLen: 1,
    badgeShape: "rounded",
    badgeBgColor: "#0d9488",
    badgeFgColor: "#ffffff",
    customIconExt: "none",
    customImageFit: "contain",
    baseIconSource: "pe-rsrc",
    refreshCount: 3,
    lastTrigger: "hue-shift",
    isApplying: false,
    hasPendingRefresh: false,
    lastRefreshDurationMs: 18,
    lastAppliedAt: "2026-12-10T12:00:00.000Z",
    lastError: "",
  });

  assert.ok(!report.includes("Alice"));
  assert.ok(!report.includes("Diary"));
  assert.ok(!report.includes("C:\\"));
  assert.ok(report.includes("Windows 11 Home (25H2, build 10.0.26200)"));
  assert.ok(report.includes("win32/x64"));
  assert.ok(report.includes("scale=125%"));
  assert.ok(report.includes("handle=electronWindow"));
  assert.ok(report.includes("applyMode=direct"));
  assert.ok(report.includes("hue=140deg"));
  assert.ok(report.includes("inSync=true"));
  assert.ok(report.includes("frames=7 (16..256px)"));
  assert.ok(report.includes("lastTrigger=hue-shift"));
});

test("package.json, manifest.json, and versions.json stay in sync", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  const versions = JSON.parse(readFileSync(new URL("../versions.json", import.meta.url), "utf8"));

  assert.equal(pkg.version, manifest.version);
  assert.equal(versions[manifest.version], manifest.minAppVersion);
});

function buildSyntheticWindowsLnk({
  appId = "",
  relaunchIcon = "",
  relaunchCmd = "",
  args = "",
  iconLocation = "",
  iconIndex = 0,
}) {
  const chunks = [];
  const header = Buffer.alloc(76);
  header.writeUInt32LE(0x4c, 0);
  let flags = 0x80; // IsUnicode
  if (args) flags |= 0x20;
  if (iconLocation) flags |= 0x40;
  header.writeUInt32LE(flags, 0x14);
  header.writeInt32LE(iconIndex, 0x38);
  chunks.push(header);

  const pushCountedUtf16 = (str) => {
    const body = Buffer.from(str, "utf16le");
    const lenBuf = Buffer.alloc(2);
    lenBuf.writeUInt16LE(str.length, 0);
    chunks.push(lenBuf, body);
  };
  if (args) pushCountedUtf16(args);
  if (iconLocation) pushCountedUtf16(iconLocation);

  const propEntries = [];
  const pushProp = (pid, val) => {
    if (!val) return;
    const text = Buffer.from(val + "\0", "utf16le");
    const padLen = (4 - (text.length % 4)) % 4;
    const total = 4 + 4 + 1 + 2 + 2 + 4 + text.length + padLen;
    const buf = Buffer.alloc(total);
    buf.writeUInt32LE(total, 0);
    buf.writeUInt32LE(pid, 4);
    buf.writeUInt8(0, 8);
    buf.writeUInt16LE(31, 9); // VT_LPWSTR
    buf.writeUInt16LE(0, 11);
    buf.writeUInt32LE(val.length + 1, 13);
    text.copy(buf, 17);
    propEntries.push(buf);
  };

  pushProp(5, appId);
  pushProp(3, relaunchIcon);
  pushProp(2, relaunchCmd);

  if (propEntries.length > 0) {
    const propsPayload = Buffer.concat([...propEntries, Buffer.alloc(4)]);
    const storageSize = 24 + propsPayload.length;
    const storageHeader = Buffer.alloc(24);
    storageHeader.writeUInt32LE(storageSize, 0);
    storageHeader.writeUInt32LE(0x53505331, 4); // "1SPS"
    const fmtid = Buffer.from([
      0x55, 0x28, 0x4c, 0x9f, 0x79, 0x9f, 0x39, 0x4b,
      0xa8, 0xd0, 0xe1, 0xd4, 0x2d, 0xe1, 0xd5, 0xf3,
    ]);
    fmtid.copy(storageHeader, 8);

    const propStoreBody = Buffer.concat([storageHeader, propsPayload, Buffer.alloc(4)]);
    const blockHeader = Buffer.alloc(8);
    blockHeader.writeUInt32LE(8 + propStoreBody.length, 0);
    blockHeader.writeUInt32LE(0xa0000009, 4); // PropertyStoreDataBlock
    chunks.push(blockHeader, propStoreBody);
  }

  chunks.push(Buffer.alloc(4)); // TerminalBlock
  return new Uint8Array(Buffer.concat(chunks));
}

test("parseWindowsLnkBuffer extracts AppUserModelID, icon location, and arguments from MS-SHLLINK", () => {
  const lnk = buildSyntheticWindowsLnk({
    appId: "obsidian.vault.secret-diary-11223344.ideadbeef.r1",
    relaunchIcon: "C:\\Users\\Alice\\Diary\\.obsidian\\plugins\\taskbar-vaults\\vault-icon-deadbeef.ico,0",
    relaunchCmd: '"C:\\Obsidian\\Obsidian.exe" "obsidian://open?vault=Secret%20Diary"',
    args: '"obsidian://open?vault=Secret%20Diary"',
    iconLocation: "C:\\Users\\Alice\\Diary\\.obsidian\\plugins\\taskbar-vaults\\vault-icon-deadbeef.ico",
    iconIndex: 0,
  });

  const parsed = parseWindowsLnkBuffer(lnk);
  assert.ok(parsed);
  assert.equal(parsed.appId, "obsidian.vault.secret-diary-11223344.ideadbeef.r1");
  assert.ok(parsed.iconLocation.endsWith("vault-icon-deadbeef.ico"));
  assert.equal(parsed.iconIndex, 0);
  assert.ok(parsed.argumentsText.includes("obsidian://open?vault=Secret%20Diary"));

  assert.equal(parseWindowsLnkBuffer(new Uint8Array([1, 2, 3])), null);
  assert.equal(
    redactAnyObsidianAppId("obsidian.vault.secret-diary-11223344.ideadbeef.r1"),
    "obsidian.vault.<vault>-11223344.ideadbeef.r1",
  );
  assert.equal(redactAnyObsidianAppId("obsidian"), "obsidian");
  assert.equal(redactAnyObsidianAppId("Microsoft.Windows.Explorer"), "<other-app>");

  assert.equal(redactIconFilenameForDiagnostics("C:\\Obsidian\\Obsidian.exe,0"), "Obsidian.exe");
  assert.equal(
    redactIconFilenameForDiagnostics("C:\\Vault\\.obsidian\\plugins\\taskbar-vaults\\vault-icon-deadbeef.ico"),
    "vault-icon-deadbeef.ico",
  );
  assert.equal(
    redactIconFilenameForDiagnostics("C:\\Users\\Alice\\Icons\\01_temp_hourglass.ico"),
    "<external>.ico",
  );
  assert.equal(redactIconFilenameForDiagnostics(""), "<unset>");
});

test("diagnostics collectors inspect pinned shortcuts, plugin dir, sync signals, icon cache, and history safely", () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "tv-diag-test-"));
  try {
    const vaultDir = path.join(tmpRoot, "OneDrive", "Secret Vault");
    const pluginDir = path.join(vaultDir, ".obsidian", "plugins", "taskbar-vaults");
    mkdirSync(pluginDir, { recursive: true });
    mkdirSync(path.join(vaultDir, ".git"), { recursive: true });
    writeFileSync(path.join(vaultDir, ".obsidian", "core-plugins.json"), JSON.stringify({ sync: true }));

    const activeIconPath = path.join(pluginDir, "vault-icon-2222bbbb.ico");
    writeFileSync(activeIconPath, Buffer.from([0, 0, 1, 0, 1, 0]));
    writeFileSync(path.join(pluginDir, "data.json"), "{}");

    const pinnedRoot = path.join(tmpRoot, "User Pinned");
    const taskBarDir = path.join(pinnedRoot, "TaskBar");
    const implicitSub = path.join(pinnedRoot, "ImplicitAppShortcuts", "aabbccdd");
    mkdirSync(taskBarDir, { recursive: true });
    mkdirSync(implicitSub, { recursive: true });

    // Stale pinned shortcut pointing to deleted old .ico
    writeFileSync(
      path.join(implicitSub, "Secret Vault.lnk"),
      buildSyntheticWindowsLnk({
        appId: "obsidian.vault.secret-vault-1234abcd.i1111aaaa",
        iconLocation: path.join(pluginDir, "vault-icon-1111aaaa.ico"),
        args: '"obsidian://open?vault=Secret%20Vault"',
      }),
    );

    // Exact match pinned shortcut
    writeFileSync(
      path.join(taskBarDir, "Secret Vault.lnk"),
      buildSyntheticWindowsLnk({
        appId: "obsidian.vault.secret-vault-1234abcd.i2222bbbb",
        iconLocation: activeIconPath,
        args: '"obsidian://open?vault=Secret%20Vault"',
      }),
    );

    // Another vault's shortcut (should count in totals but not match this vault)
    writeFileSync(
      path.join(taskBarDir, "Other.lnk"),
      buildSyntheticWindowsLnk({
        appId: "obsidian.vault.other-9999eeee.i3333cccc",
        iconLocation: "C:\\Other\\vault-icon-3333cccc.ico",
      }),
    );

    const pinned = inspectPinnedShortcuts({
      expectedAppId: "obsidian.vault.secret-vault-1234abcd.i2222bbbb",
      expectedHash8: "1234abcd",
      vaultName: "Secret Vault",
      pluginDir,
      activeIconPath,
      userPinnedDir: pinnedRoot,
    });

    assert.equal(pinned.scanned, true);
    assert.equal(pinned.totalObsidianLinks, 3);
    assert.equal(pinned.totalVaultLinks, 3);
    assert.equal(pinned.matchedVaultLinks.length, 2);

    const stale = pinned.matchedVaultLinks.find((x) => x.source === "Implicit");
    const exact = pinned.matchedVaultLinks.find((x) => x.source === "TaskBar");
    assert.ok(stale);
    assert.ok(exact);
    assert.equal(stale.appIdMatch, "stale-icon-hash");
    assert.equal(stale.iconExists, false);
    assert.equal(stale.matchesActiveIcon, false);
    assert.ok(!stale.appIdRedacted.includes("secret"));

    assert.equal(exact.appIdMatch, "exact");
    assert.equal(exact.iconExists, true);
    assert.equal(exact.matchesActiveIcon, true);

    const dirFiles = inspectPluginDirFiles(pluginDir, activeIconPath);
    assert.equal(dirFiles.icoFiles.length, 1);
    assert.equal(dirFiles.icoFiles[0].name, "vault-icon-2222bbbb.ico");
    assert.ok(dirFiles.iconPathLen === activeIconPath.length);
    assert.ok(dirFiles.dataJsonMtimeIso.length > 0);

    const signals = detectSyncSignals(vaultDir, ".obsidian");
    assert.ok(signals.includes("onedrive"));
    assert.ok(signals.includes("obsidian-sync"));
    assert.ok(signals.includes("git"));

    const cacheDir = path.join(tmpRoot, "ExplorerCache");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(path.join(cacheDir, "iconcache_32.db"), Buffer.alloc(2048));
    writeFileSync(path.join(cacheDir, "iconcache_48.db"), Buffer.alloc(4096));
    writeFileSync(path.join(cacheDir, "thumbcache_32.db"), Buffer.alloc(1024));
    const cacheDiag = inspectWindowsIconCache(cacheDir);
    assert.equal(cacheDiag.available, true);
    assert.equal(cacheDiag.dbCount, 2);
    assert.equal(cacheDiag.totalBytes, 6144);

    const obsCfgPath = path.join(tmpRoot, "obsidian.json");
    writeFileSync(
      obsCfgPath,
      JSON.stringify({
        vaults: {
          a: { path: "C:\\Vaults\\Secret Vault", open: true },
          b: { path: "D:\\Backup\\Secret Vault", open: false },
          c: { path: "C:\\Vaults\\Work", open: true },
        },
      }),
    );
    const vaultsReg = inspectObsidianVaultsRegistry("secret-vault", obsCfgPath);
    assert.equal(vaultsReg.available, true);
    assert.equal(vaultsReg.totalVaults, 3);
    assert.equal(vaultsReg.openVaults, 2);
    assert.equal(vaultsReg.sameSlugCount, 2);

    // Ring buffer caps at 20 and redacts local paths in detail strings
    for (let i = 0; i < 25; i++) {
      appendDiagnosticEvent(pluginDir, {
        ts: `2026-12-12T00:00:${String(i).padStart(2, "0")}.000Z`,
        event: i === 24 ? "error" : "boot",
        ver: "1.1.0",
        obs: "1.15.1",
        osBuild: "26200",
        detail: i === 24 ? "Failed at C:\\Users\\Alice\\Secret Vault\\icon.ico" : `run=${i}`,
      });
    }
    const history = readDiagnosticHistory(pluginDir);
    assert.equal(history.length, 20);
    assert.equal(history[0].detail, "run=5");
    assert.ok(!history[19].detail.includes("Alice"));
    assert.ok(history[19].detail.includes("<path>"));

    // Full formatted report contains all new sections and leaks zero PII
    const report = formatDiagnosticsReport({
      pluginVersion: "1.1.0",
      minAppVersion: "1.4.0",
      obsidianVersion: "1.15.1",
      electronVersion: "35.0.0",
      chromiumVersion: "134.0.0.0",
      platform: "win32",
      arch: "x64",
      osRelease: "10.0.26200",
      osVersion: "Windows 11 Home",
      osDisplay: "Windows 11 Home (25H2, build 10.0.26200)",
      dpiScalePercent: 125,
      supported: true,
      enabled: true,
      applied: true,
      applyToPopouts: true,
      appliedWindowCount: 1,
      detectedWindowCount: 1,
      windowHandleSource: "electronWindow",
      hasSetIcon: true,
      lastApplyMode: "direct",
      appIdRedacted: "obsidian.vault.<vault>-1234abcd.i2222bbbb",
      appIdLength: 42,
      appIdRevision: 0,
      displayNameMode: "default",
      relaunchExecExists: true,
      relaunchCommandValid: true,
      vaultPathTraits: "local, ascii, spaces, onedrive, len=45",
      iconMode: "auto-badge",
      obsidianOverlay: "none",
      obsidianHueRotate: 0,
      iconPlanKind: "auto-badge",
      iconFileLabel: "vault-icon-2222bbbb.ico",
      iconExists: true,
      iconValidIco: true,
      iconSizeBytes: 12345,
      iconFrameSummary: "7 (16..256px, png=7)",
      iconNativeImage: "ok (256x256)",
      iconSpecInSync: true,
      savedSpecHash: "a1b2c3d4e5f6",
      computedSpecHash: "a1b2c3d4e5f6",
      badgeTextSource: "auto",
      badgeConfiguredLen: 0,
      badgeEffectiveLen: 2,
      badgeShape: "rounded",
      badgeBgColor: "#6c47ff",
      badgeFgColor: "#ffffff",
      customIconExt: "none",
      customImageFit: "contain",
      baseIconSource: "untested",
      refreshCount: 2,
      lastTrigger: "layout-ready",
      isApplying: false,
      hasPendingRefresh: false,
      lastRefreshDurationMs: 12,
      lastAppliedAt: "2026-12-12T00:00:24.000Z",
      lastError: "",
      syncSignals: signals,
      pluginDirFiles: dirFiles,
      pinnedShortcuts: pinned,
      winIconCache: cacheDiag,
      obsidianVaults: vaultsReg,
      recentEvents: history,
      deepProbe: {
        status: "ok",
        probedAt: "2026-12-12T00:01:00.000Z",
        durationMs: 420,
        iconAttrs: "Archive, RecallOnDataAccess",
        iconLinkType: "none",
        taskbarGlom: "main=0,mm=0,align=1",
        explorerStartedAt: "2026-12-12T00:00:00.000Z",
        taskbarMods: ["Windhawk"],
        hwndProbeStatus: "ok",
        liveWindows: [
          {
            isCurrentPid: true,
            propCount: 4,
            appIdRedacted: "obsidian.vault.<vault>-1234abcd.i2222bbbb",
            appIdMatch: "exact",
            relaunchIconFile: "vault-icon-2222bbbb.ico",
            relaunchIconMatchesActive: true,
            hasRelaunchCmd: true,
            hasDisplayName: true,
            hIconSmall: "ok",
            hIconBig: "ok",
          },
        ],
      },
    });

    assert.ok(!report.includes("Alice"));
    assert.ok(!report.includes("Secret"));
    assert.ok(!report.includes("C:\\"));
    assert.ok(report.includes("Sync Signals:  onedrive, obsidian-sync, git"));
    assert.ok(report.includes("Pinned .lnk:   matched=2 · totalVaultLinks=3 · totalObsidianLinks=3"));
    assert.ok(report.includes("stale-icon-hash"));
    assert.ok(report.includes("Win IconCache: dbs=2 (6.0KB)"));
    assert.ok(report.includes("Vault Reg:     total=3 · open=2 · sameSlug=2"));
    assert.ok(report.includes("iconAttrs=Archive, RecallOnDataAccess"));
    assert.ok(report.includes("mods=Windhawk"));
    assert.ok(report.includes("Live HWNDs:    count=1"));
    assert.ok(report.includes("Recent Events: (20 persisted)"));
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
