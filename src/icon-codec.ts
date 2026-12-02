import type { BadgeShape, ImageFitMode } from "./types.ts";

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

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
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
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode image file"));
      el.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Converts a PNG/JPG/WebP/GIF/SVG image Blob into a multi-resolution Windows .ico buffer.
 */
export async function imageBlobToIco(
  blob: Blob,
  fitMode: ImageFitMode = "contain",
  sizes: readonly number[] = STANDARD_ICO_SIZES,
): Promise<Uint8Array> {
  const img = await loadImageFromBlob(blob);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) {
    throw new Error("Image has zero dimensions");
  }

  const frames: IcoFrame[] = [];
  for (const size of sizes) {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable");
    }

    ctx.clearRect(0, 0, size, size);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    if (fitMode === "cover") {
      const scale = Math.max(size / srcW, size / srcH);
      const drawW = srcW * scale;
      const drawH = srcH * scale;
      const dx = (size - drawW) / 2;
      const dy = (size - drawH) / 2;
      ctx.drawImage(img, dx, dy, drawW, drawH);
    } else {
      const scale = Math.min(size / srcW, size / srcH);
      const drawW = srcW * scale;
      const drawH = srcH * scale;
      const dx = (size - drawW) / 2;
      const dy = (size - drawH) / 2;
      ctx.drawImage(img, dx, dy, drawW, drawH);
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
  const canvas = document.createElement("canvas");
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
  const charCount = Array.from(label).length;
  const isAscii = /^[\x00-\x7F]+$/.test(label);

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
 */
export async function generateBadgeIco(
  text: string,
  bgColor: string,
  fgColor: string,
  shape: BadgeShape = "rounded",
  sizes: readonly number[] = STANDARD_ICO_SIZES,
): Promise<Uint8Array> {
  const frames: IcoFrame[] = [];
  for (const size of sizes) {
    const canvas = renderBadgeCanvas(size, text, bgColor, fgColor, shape);
    const png = await canvasToPngBytes(canvas);
    frames.push({ size, png });
  }
  return encodePngsToIco(frames);
}
