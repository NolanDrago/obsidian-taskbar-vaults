import type { BadgeShape, IconLayout, ImageFitMode } from "./types.ts";

export interface IcoFrame {
  size: number;
  png: Uint8Array;
}

export const STANDARD_ICO_SIZES: readonly number[] = [16, 24, 32, 48, 64, 128, 256];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function hasPngSignature(buf: Uint8Array): boolean {
  if (buf.byteLength < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (buf[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

/**
 * Scans a binary buffer (such as a PE `.rsrc` section) for embedded PNG payloads,
 * walking PNG chunks to IEND, and returns a clean copy of the highest-resolution PNG found.
 */
export function extractLargestPngFromBuffer(buf: Uint8Array): Uint8Array | null {
  if (buf.byteLength < 33) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  let bestStart = -1;
  let bestEnd = -1;
  let bestArea = -1;

  for (let i = 0; i <= buf.byteLength - 33; i++) {
    if (buf[i] !== 0x89 || buf[i + 1] !== 0x50 || buf[i + 2] !== 0x4e || buf[i + 3] !== 0x47) {
      continue;
    }
    if (buf[i + 4] !== 0x0d || buf[i + 5] !== 0x0a || buf[i + 6] !== 0x1a || buf[i + 7] !== 0x0a) {
      continue;
    }

    // Verify first chunk is IHDR (length = 13, type = "IHDR")
    const ihdrLen = view.getUint32(i + 8, false);
    if (
      ihdrLen !== 13 ||
      buf[i + 12] !== 0x49 ||
      buf[i + 13] !== 0x48 ||
      buf[i + 14] !== 0x44 ||
      buf[i + 15] !== 0x52
    ) {
      continue;
    }

    const width = view.getUint32(i + 16, false);
    const height = view.getUint32(i + 20, false);
    if (width === 0 || height === 0 || width > 4096 || height > 4096) {
      continue;
    }

    // Walk PNG chunks until IEND
    let cursor = i + 8;
    let end = -1;
    while (cursor + 12 <= buf.byteLength) {
      const chunkLen = view.getUint32(cursor, false);
      const nextCursor = cursor + 12 + chunkLen;
      if (nextCursor > buf.byteLength || nextCursor <= cursor) {
        break;
      }
      const isIend =
        buf[cursor + 4] === 0x49 &&
        buf[cursor + 5] === 0x45 &&
        buf[cursor + 6] === 0x4e &&
        buf[cursor + 7] === 0x44;
      cursor = nextCursor;
      if (isIend) {
        end = cursor;
        break;
      }
    }

    if (end > i) {
      const area = width * height;
      if (area > bestArea) {
        bestArea = area;
        bestStart = i;
        bestEnd = end;
      }
      i = end - 1;
    }
  }

  if (bestStart < 0 || bestEnd <= bestStart) {
    return null;
  }

  return buf.slice(bestStart, bestEnd);
}

/**
 * Pure-JS PNG-in-ICO container encoder (ICONDIR + ICONDIRENTRY[] + raw PNG payloads).
 * Compatible with Windows Vista / 7 / 10 / 11 taskbar and Explorer icon caches.
 */
export function encodePngsToIco(frames: readonly IcoFrame[]): Uint8Array {
  if (frames.length === 0) {
    throw new Error("encodePngsToIco requires at least one frame");
  }

  for (const frame of frames) {
    if (!Number.isInteger(frame.size) || frame.size < 1 || frame.size > 256) {
      throw new Error(`Invalid ICO frame size: ${frame.size} (must be 1..256)`);
    }
    if (frame.png.byteLength === 0) {
      throw new Error(`Empty PNG payload for size ${frame.size}`);
    }
  }

  const headerSize = 6;
  const dirEntrySize = 16;
  const directoryTotal = headerSize + frames.length * dirEntrySize;
  const payloadTotal = frames.reduce((sum, f) => sum + f.png.byteLength, 0);
  const totalBytes = directoryTotal + payloadTotal;

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  // ICONDIR header
  view.setUint16(0, 0, true); // idReserved = 0
  view.setUint16(2, 1, true); // idType = 1 (ICO)
  view.setUint16(4, frames.length, true); // idCount

  let dataOffset = directoryTotal;
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const entryOffset = headerSize + i * dirEntrySize;
    const dimByte = frame.size === 256 ? 0 : frame.size;

    view.setUint8(entryOffset + 0, dimByte); // bWidth
    view.setUint8(entryOffset + 1, dimByte); // bHeight
    view.setUint8(entryOffset + 2, 0); // bColorCount
    view.setUint8(entryOffset + 3, 0); // bReserved
    view.setUint16(entryOffset + 4, 1, true); // wPlanes
    view.setUint16(entryOffset + 6, 32, true); // wBitCount (32-bit RGBA)
    view.setUint32(entryOffset + 8, frame.png.byteLength, true); // dwBytesInRes
    view.setUint32(entryOffset + 12, dataOffset, true); // dwImageOffset

    out.set(frame.png, dataOffset);
    dataOffset += frame.png.byteLength;
  }

  return out;
}

/**
 * Validates ICO header structure and verifies all image entry bounds fit inside buffer.
 */
export function isValidIcoBuffer(buf: Uint8Array): boolean {
  if (buf.byteLength < 22) return false;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  const reserved = view.getUint16(0, true);
  const type = view.getUint16(2, true);
  const count = view.getUint16(4, true);

  if (reserved !== 0 || type !== 1 || count < 1) {
    return false;
  }

  const directoryEnd = 6 + count * 16;
  if (buf.byteLength < directoryEnd) {
    return false;
  }

  for (let i = 0; i < count; i++) {
    const entryOffset = 6 + i * 16;
    const bytesInRes = view.getUint32(entryOffset + 8, true);
    const imageOffset = view.getUint32(entryOffset + 12, true);
    if (bytesInRes === 0 || imageOffset < directoryEnd) {
      return false;
    }
    if (imageOffset + bytesInRes > buf.byteLength) {
      return false;
    }
  }

  return true;
}

export interface IcoInspection {
  valid: boolean;
  frameCount: number;
  sizes: number[];
  pngFrames: number;
  bmpFrames: number;
}

/**
 * Inspects an ICO buffer and returns validity, frame count, encoding breakdown, and sorted frame dimensions.
 */
export function inspectIcoBuffer(buf: Uint8Array): IcoInspection {
  if (!isValidIcoBuffer(buf)) {
    return { valid: false, frameCount: 0, sizes: [], pngFrames: 0, bmpFrames: 0 };
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const count = view.getUint16(4, true);
  const sizes: number[] = [];
  let pngFrames = 0;
  let bmpFrames = 0;
  for (let i = 0; i < count; i++) {
    const entryOffset = 6 + i * 16;
    const rawW = view.getUint8(entryOffset);
    sizes.push(rawW === 0 ? 256 : rawW);
    const bytesInRes = view.getUint32(entryOffset + 8, true);
    const imageOffset = view.getUint32(entryOffset + 12, true);
    const slice = buf.subarray(imageOffset, imageOffset + bytesInRes);
    if (hasPngSignature(slice)) {
      pngFrames += 1;
    } else {
      bmpFrames += 1;
    }
  }
  sizes.sort((a, b) => a - b);
  return { valid: true, frameCount: count, sizes, pngFrames, bmpFrames };
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Returns a browser-renderable data URL for previewing an ICO file inside Settings.
 */
export function icoBufferToPreviewDataUrl(buf: Uint8Array): string | null {
  if (!isValidIcoBuffer(buf)) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const count = view.getUint16(4, true);

  let bestPng: Uint8Array | null = null;
  let bestSize = -1;

  for (let i = 0; i < count; i++) {
    const entryOffset = 6 + i * 16;
    const rawW = view.getUint8(entryOffset);
    const dim = rawW === 0 ? 256 : rawW;
    const bytesInRes = view.getUint32(entryOffset + 8, true);
    const imageOffset = view.getUint32(entryOffset + 12, true);
    const slice = buf.subarray(imageOffset, imageOffset + bytesInRes);

    if (hasPngSignature(slice) && dim > bestSize) {
      bestSize = dim;
      bestPng = slice;
    }
  }

  if (bestPng) {
    return `data:image/png;base64,${uint8ToBase64(bestPng)}`;
  }
  return `data:image/x-icon;base64,${uint8ToBase64(buf)}`;
}

/**
 * Extracts a browser-decodable Blob from a valid ICO file (preferring the largest PNG frame).
 */
export function icoBufferToImageBlob(buf: Uint8Array): Blob | null {
  if (!isValidIcoBuffer(buf)) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const count = view.getUint16(4, true);

  let bestPng: Uint8Array | null = null;
  let bestSize = -1;

  for (let i = 0; i < count; i++) {
    const entryOffset = 6 + i * 16;
    const rawW = view.getUint8(entryOffset);
    const dim = rawW === 0 ? 256 : rawW;
    const bytesInRes = view.getUint32(entryOffset + 8, true);
    const imageOffset = view.getUint32(entryOffset + 12, true);
    const slice = buf.subarray(imageOffset, imageOffset + bytesInRes);

    if (hasPngSignature(slice) && dim > bestSize) {
      bestSize = dim;
      bestPng = slice;
    }
  }

  if (bestPng) {
    const copy = new Uint8Array(bestPng.byteLength);
    copy.set(bestPng);
    return new Blob([copy], { type: "image/png" });
  }
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Blob([copy], { type: "image/x-icon" });
}

const IMAGE_OP_TIMEOUT_MS = 5000;

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("Canvas PNG encoding timed out"));
    }, IMAGE_OP_TIMEOUT_MS);

    canvas.toBlob((result) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (result) resolve(result);
      else reject(new Error("Canvas failed to encode PNG blob"));
    }, "image/png");
  });
  const arrayBuffer = await blob.arrayBuffer();
  return new Uint8Array(arrayBuffer);
}

async function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("Timed out while decoding image file"));
      }, IMAGE_OP_TIMEOUT_MS);

      const el = new Image();
      el.onload = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(el);
      };
      el.onerror = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(new Error("Failed to decode image file"));
      };
      el.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadOptionalBaseIcon(baseIconPng?: Uint8Array | null): Promise<HTMLImageElement | null> {
  if (!baseIconPng || baseIconPng.byteLength === 0) return null;
  try {
    const copy = new Uint8Array(baseIconPng.byteLength);
    copy.set(baseIconPng);
    return await loadImageFromBlob(new Blob([copy], { type: "image/png" }));
  } catch {
    return null;
  }
}

function drawFallbackCrystal(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  boxSize: number,
): void {
  const px = (nx: number) => x + nx * boxSize;
  const py = (ny: number) => y + ny * boxSize;

  ctx.save();
  // Base silhouette
  ctx.beginPath();
  ctx.moveTo(px(0.56), py(0.05));
  ctx.lineTo(px(0.84), py(0.32));
  ctx.lineTo(px(0.88), py(0.68));
  ctx.lineTo(px(0.66), py(0.95));
  ctx.lineTo(px(0.28), py(0.86));
  ctx.lineTo(px(0.14), py(0.54));
  ctx.lineTo(px(0.3), py(0.2));
  ctx.closePath();

  const grad = ctx.createLinearGradient(px(0.2), py(0.08), px(0.85), py(0.92));
  grad.addColorStop(0, "#a882ff");
  grad.addColorStop(0.5, "#7c3aed");
  grad.addColorStop(1, "#4c1d95");
  ctx.fillStyle = grad;
  ctx.fill();

  // Light upper facet
  ctx.beginPath();
  ctx.moveTo(px(0.56), py(0.05));
  ctx.lineTo(px(0.84), py(0.32));
  ctx.lineTo(px(0.54), py(0.54));
  ctx.lineTo(px(0.3), py(0.2));
  ctx.closePath();
  ctx.fillStyle = "rgba(255, 255, 255, 0.24)";
  ctx.fill();

  // Deep lower-left facet
  ctx.beginPath();
  ctx.moveTo(px(0.14), py(0.54));
  ctx.lineTo(px(0.54), py(0.54));
  ctx.lineTo(px(0.66), py(0.95));
  ctx.lineTo(px(0.28), py(0.86));
  ctx.closePath();
  ctx.fillStyle = "rgba(25, 10, 60, 0.34)";
  ctx.fill();
  ctx.restore();
}

export function normalizeHueRotate(degrees: number | undefined): number {
  if (typeof degrees !== "number" || !Number.isFinite(degrees)) {
    return 0;
  }
  const normalized = Math.round(degrees) % 360;
  return normalized < 0 ? normalized + 360 : normalized;
}

function drawObsidianBase(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  boxSize: number,
  baseImg: HTMLImageElement | null,
  hueRotateDeg: number = 0,
): void {
  const hue = normalizeHueRotate(hueRotateDeg);
  ctx.save();
  if (hue !== 0) {
    ctx.filter = `hue-rotate(${hue}deg)`;
  }
  if (baseImg) {
    drawImageFitted(ctx, baseImg, x, y, boxSize, "contain");
  } else {
    drawFallbackCrystal(ctx, x, y, boxSize);
  }
  ctx.restore();
}

function drawCornerOverlayBase(
  ctx: CanvasRenderingContext2D,
  size: number,
  baseImg: HTMLImageElement | null,
  hueRotateDeg: number = 0,
): void {
  const baseSize = size * 0.8;
  const baseX = size * 0.02;
  const baseY = size - baseSize - size * 0.02;
  drawObsidianBase(ctx, baseX, baseY, baseSize, baseImg, hueRotateDeg);
}

/**
 * Generates a full-size hue-shifted Obsidian .ico across all standard Windows taskbar resolutions.
 */
export async function generateTintedObsidianIco(
  baseIconPng: Uint8Array | null,
  hueRotateDeg: number,
  sizes: readonly number[] = STANDARD_ICO_SIZES,
): Promise<Uint8Array> {
  const baseImg = await loadOptionalBaseIcon(baseIconPng);
  const hue = normalizeHueRotate(hueRotateDeg);

  const frames: IcoFrame[] = [];
  for (const size of sizes) {
    const canvas = createEl("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable");
    }

    ctx.clearRect(0, 0, size, size);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    drawObsidianBase(ctx, 0, 0, size, baseImg, hue);

    const png = await canvasToPngBytes(canvas);
    frames.push({ size, png });
  }

  return encodePngsToIco(frames);
}

function getCornerOverlayRect(size: number): { x: number; y: number; box: number } {
  const box = size * 0.54;
  const x = size - box - size * 0.01;
  const y = size * 0.01;
  return { x, y, box };
}

function drawImageFitted(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  targetX: number,
  targetY: number,
  targetSize: number,
  fitMode: ImageFitMode,
): void {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) return;

  ctx.save();
  if (fitMode === "cover") {
    ctx.beginPath();
    ctx.rect(targetX, targetY, targetSize, targetSize);
    ctx.clip();
    const scale = Math.max(targetSize / srcW, targetSize / srcH);
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    const dx = targetX + (targetSize - drawW) / 2;
    const dy = targetY + (targetSize - drawH) / 2;
    ctx.drawImage(img, dx, dy, drawW, drawH);
  } else {
    const scale = Math.min(targetSize / srcW, targetSize / srcH);
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    const dx = targetX + (targetSize - drawW) / 2;
    const dy = targetY + (targetSize - drawH) / 2;
    ctx.drawImage(img, dx, dy, drawW, drawH);
  }
  ctx.restore();
}

/**
 * Converts a PNG/JPG/WebP/GIF/SVG (or extracted ICO) image Blob into a multi-resolution Windows .ico buffer.
 * Supports full-icon replacement as well as pure-transparent top-right corner overlay over the Obsidian base icon.
 */
export async function imageBlobToIco(
  blob: Blob,
  fitMode: ImageFitMode = "contain",
  sizes: readonly number[] = STANDARD_ICO_SIZES,
  layout: IconLayout = "full",
  baseIconPng?: Uint8Array | null,
  baseHueRotateDeg: number = 0,
): Promise<Uint8Array> {
  const img = await loadImageFromBlob(blob);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) {
    throw new Error("Image has zero dimensions");
  }

  const baseImg = layout === "corner-overlay" ? await loadOptionalBaseIcon(baseIconPng) : null;

  const frames: IcoFrame[] = [];
  for (const size of sizes) {
    const canvas = createEl("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable");
    }

    ctx.clearRect(0, 0, size, size);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    if (layout === "corner-overlay") {
      drawCornerOverlayBase(ctx, size, baseImg, baseHueRotateDeg);
      const { x, y, box } = getCornerOverlayRect(size);
      drawImageFitted(ctx, img, x, y, box, fitMode);
    } else {
      drawImageFitted(ctx, img, 0, 0, size, fitMode);
    }

    const png = await canvasToPngBytes(canvas);
    frames.push({ size, png });
  }

  return encodePngsToIco(frames);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function renderBadgeCanvas(
  size: number,
  text: string,
  bgColor: string,
  fgColor: string,
  shape: BadgeShape = "rounded",
): HTMLCanvasElement {
  const canvas = createEl("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D canvas context unavailable");
  }

  ctx.clearRect(0, 0, size, size);
  const pad = Math.max(1, Math.round(size * 0.04));
  const box = size - pad * 2;

  ctx.save();
  if (shape === "circle") {
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, box / 2, 0, Math.PI * 2);
    ctx.closePath();
  } else {
    drawRoundedRectPath(ctx, pad, pad, box, box, box * 0.24);
  }
  ctx.fillStyle = bgColor || "#6c47ff";
  ctx.fill();

  // Subtle vertical sheen & crisp edge for Windows 11 taskbar readability
  const sheen = ctx.createLinearGradient(0, pad, 0, pad + box);
  sheen.addColorStop(0, "rgba(255, 255, 255, 0.14)");
  sheen.addColorStop(0.5, "rgba(255, 255, 255, 0)");
  sheen.addColorStop(1, "rgba(0, 0, 0, 0.16)");
  ctx.fillStyle = sheen;
  ctx.fill();

  ctx.lineWidth = Math.max(1, size * 0.025);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
  ctx.stroke();
  ctx.restore();

  const label = text.trim() || "V";
  const labelChars = Array.from(label);
  const charCount = labelChars.length;
  const isAscii = labelChars.every((ch) => (ch.codePointAt(0) ?? 0) <= 0x7f);

  let fontRatio = 0.54;
  if (charCount >= 3) {
    fontRatio = 0.34;
  } else if (charCount === 2) {
    fontRatio = isAscii ? 0.46 : 0.4;
  } else {
    fontRatio = isAscii ? 0.58 : 0.54;
  }

  const fontSize = Math.max(8, Math.round(box * fontRatio));
  ctx.fillStyle = fgColor || "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${fontSize}px "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "Segoe UI Emoji", sans-serif`;

  // Optical vertical centering using actual glyph bounds when available
  const metrics = ctx.measureText(label);
  const ascent = metrics.actualBoundingBoxAscent;
  const descent = metrics.actualBoundingBoxDescent;
  let centerY = size / 2;
  if (typeof ascent === "number" && typeof descent === "number" && ascent + descent > 0) {
    centerY = size / 2 + (ascent - descent) / 2;
  }

  ctx.fillText(label, size / 2, centerY, box * 0.86);
  return canvas;
}

/**
 * Generates a crisp multi-resolution Windows .ico badge from text + colors + shape.
 * Supports both full-icon and top-right corner overlay over the Obsidian base icon.
 */
export async function generateBadgeIco(
  text: string,
  bgColor: string,
  fgColor: string,
  shape: BadgeShape = "rounded",
  sizes: readonly number[] = STANDARD_ICO_SIZES,
  layout: IconLayout = "full",
  baseIconPng?: Uint8Array | null,
  baseHueRotateDeg: number = 0,
): Promise<Uint8Array> {
  const baseImg = layout === "corner-overlay" ? await loadOptionalBaseIcon(baseIconPng) : null;

  const frames: IcoFrame[] = [];
  for (const size of sizes) {
    let canvas: HTMLCanvasElement;
    if (layout === "corner-overlay") {
      canvas = createEl("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("2D canvas context unavailable");
      }
      ctx.clearRect(0, 0, size, size);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      drawCornerOverlayBase(ctx, size, baseImg, baseHueRotateDeg);
      const { x, y, box } = getCornerOverlayRect(size);
      const oversampledSize = Math.max(32, Math.round(box * 2));
      const badgeCanvas = renderBadgeCanvas(oversampledSize, text, bgColor, fgColor, shape);
      ctx.drawImage(badgeCanvas, x, y, box, box);
    } else {
      canvas = renderBadgeCanvas(size, text, bgColor, fgColor, shape);
    }
    const png = await canvasToPngBytes(canvas);
    frames.push({ size, png });
  }
  return encodePngsToIco(frames);
}
