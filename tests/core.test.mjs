import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAsciiSlug,
  buildIconCacheSuffix,
  buildRelaunchCommand,
  buildVaultIdentity,
  deriveDefaultBadgeColor,
  deriveDefaultBadgeText,
  escapeWindowsQuotedArg,
  normalizeVaultPath,
} from "../src/identity.ts";
import {
  encodePngsToIco,
  extractLargestPngFromBuffer,
  icoBufferToPreviewDataUrl,
  isValidIcoBuffer,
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
