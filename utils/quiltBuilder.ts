import { Crop } from 'react-image-crop';

import { drawSourceOntoDest } from './canvas';
import { COLS, FRAME_WIDTH } from './constant';

const FULL_FRAME_CROP: Crop = {
  unit: '%',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
};

function normalizeCropToPercent(cropRegion: Crop | undefined, sourceW: number, sourceH: number): Crop {
  if (!cropRegion || !cropRegion.width || !cropRegion.height) {
    return FULL_FRAME_CROP;
  }
  if (cropRegion.unit === '%') {
    return cropRegion;
  }
  return {
    unit: '%',
    x: (cropRegion.x / sourceW) * 100,
    y: (cropRegion.y / sourceH) * 100,
    width: (cropRegion.width / sourceW) * 100,
    height: (cropRegion.height / sourceH) * 100,
  };
}

export interface BuildQuiltOptions {
  focus?: number;
  cropRegion?: Crop;
  reverseOrder?: boolean;
  targetAspectRatio?: number;
}

/**
 * Computes the effective tile aspect ratio after applying any custom cropRegion,
 * so callers pushing to Looking Glass Bridge / Blocks pass the true tile aspect.
 */
export function getQuiltTileAspect(
  firstFrame: HTMLCanvasElement | undefined,
  cropRegion?: Crop,
  targetAspectRatio = 16 / 9
): number {
  let tileAspect = firstFrame ? firstFrame.width / firstFrame.height : targetAspectRatio;

  if (firstFrame && cropRegion?.width && cropRegion?.height) {
    const cropW =
      cropRegion.unit === '%'
        ? (firstFrame.width * cropRegion.width) / 100
        : cropRegion.width;
    const cropH =
      cropRegion.unit === '%'
        ? (firstFrame.height * cropRegion.height) / 100
        : cropRegion.height;

    if (cropW > 0 && cropH > 0) {
      tileAspect = cropW / cropH;
    }
  }

  return tileAspect;
}

/**
 * Pure-canvas Quilt builder matching QuiltImage.tsx 1-to-1.
 */
export function buildQuiltCanvas(
  inputFrames: HTMLCanvasElement[],
  options: BuildQuiltOptions = {}
): HTMLCanvasElement {
  const { focus = 0, cropRegion, reverseOrder = false, targetAspectRatio = 16 / 9 } = options;
  const orderedFrames = reverseOrder ? [...inputFrames].reverse() : inputFrames;

  const firstFrame = orderedFrames[0];
  const tileAspect = getQuiltTileAspect(firstFrame, cropRegion, targetAspectRatio);

  const frameHeight = Math.floor(FRAME_WIDTH / tileAspect);
  const rows = Math.max(1, Math.ceil(orderedFrames.length / COLS));

  const quiltCanvas = document.createElement('canvas');
  quiltCanvas.width = COLS * FRAME_WIDTH;
  quiltCanvas.height = rows * frameHeight;

  const ctx = quiltCanvas.getContext('2d')!;
  ctx.fillStyle = 'black';
  ctx.fillRect(0, 0, quiltCanvas.width, quiltCanvas.height);

  for (let i = 0; i < orderedFrames.length; i++) {
    const frame = orderedFrames[i];
    const col = i % COLS;
    const row = rows - 1 - Math.floor(i / COLS);
    const x = col * FRAME_WIDTH;
    const y = row * frameHeight;

    const offset = (i - orderedFrames.length / 2) * -focus * frame.width;
    const normalizedCrop = normalizeCropToPercent(cropRegion, frame.width, frame.height);

    drawSourceOntoDest(frame, quiltCanvas, normalizedCrop, {
      dx: x,
      dy: y,
      dw: FRAME_WIDTH,
      dh: frameHeight,
      sourceOffsetX: offset,
      fillEdge: true,
    });
  }

  return quiltCanvas;
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode Quilt PNG blob'));
    }, 'image/png');
  });
}

/**
 * Renders a 3D multi-view status Quilt with a zero-parallax screen-plane anchor grid
 * and progressive negative horizontal parallax so status text pops forward into Z-space.
 */
export function buildStatusSplashQuilt(
  headline: string,
  subline: string,
  options: {
    viewCount?: number;
    aspectRatio?: number;
    popPx?: number; // ~14px for Capturing, ~26px for Processing
    accentColor?: string;
  } = {}
): HTMLCanvasElement {
  const {
    viewCount = COLS * 6,
    aspectRatio = 16 / 9,
    popPx = 18,
    accentColor = '#38bdf8',
  } = options;

  const tileW = FRAME_WIDTH;
  const tileH = Math.floor(FRAME_WIDTH / aspectRatio);
  const rows = Math.ceil(viewCount / COLS);

  const quiltCanvas = document.createElement('canvas');
  quiltCanvas.width = COLS * tileW;
  quiltCanvas.height = rows * tileH;

  const ctx = quiltCanvas.getContext('2d')!;
  ctx.fillStyle = '#050811';
  ctx.fillRect(0, 0, quiltCanvas.width, quiltCanvas.height);

  for (let i = 0; i < viewCount; i++) {
    const col = i % COLS;
    const row = rows - 1 - Math.floor(i / COLS);
    const originX = col * tileW;
    const originY = row * tileH;

    // Normalized view position [-0.5 .. +0.5] across the view cone
    const norm = viewCount > 1 ? i / (viewCount - 1) - 0.5 : 0;
    const shiftX = -norm * popPx;

    ctx.save();
    ctx.beginPath();
    ctx.rect(originX, originY, tileW, tileH);
    ctx.clip();

    // 1. Zero-parallax screen-plane anchor border & subtle grid (z = 0)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 4;
    ctx.strokeRect(originX + 24, originY + 24, tileW - 48, tileH - 48);

    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 3;
    ctx.strokeRect(originX + 36, originY + 36, tileW - 72, tileH - 72);

    // 2. Forward Z-pop badge & headline text
    const centerX = originX + tileW / 2 + shiftX;
    const centerY = originY + tileH / 2;

    ctx.fillStyle = accentColor;
    ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('PHILA3D // LOOKING GLASS BOOTH', centerX, centerY - 52);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 46px system-ui, -apple-system, sans-serif';
    ctx.fillText(headline, centerX, centerY + 8);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '26px system-ui, -apple-system, sans-serif';
    ctx.fillText(subline, centerX, centerY + 58);

    ctx.restore();
  }

  return quiltCanvas;
}

export interface BuildLogoSplashOptions {
  viewCount?: number;
  aspectRatio?: number;
  glassesPopPx?: number;
  darkBackground?: boolean;
  phaseOffset?: number;
  subtitle?: string;
}

function loadLogoImage(dataUrl: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function separateLogoLayers(
  img: HTMLImageElement,
  darkBackground: boolean
): { baseLayer: HTMLCanvasElement; glassesLayer: HTMLCanvasElement } {
  const maxDim = 560;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(1, Math.round((img.naturalWidth || 400) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || 400) * scale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const srcCtx = srcCanvas.getContext('2d')!;
  srcCtx.drawImage(img, 0, 0, w, h);

  const srcData = srcCtx.getImageData(0, 0, w, h);
  const pixels = srcData.data;

  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = w;
  baseCanvas.height = h;
  const baseCtx = baseCanvas.getContext('2d')!;
  const baseImg = baseCtx.createImageData(w, h);

  const glassesCanvas = document.createElement('canvas');
  glassesCanvas.width = w;
  glassesCanvas.height = h;
  const glassesCtx = glassesCanvas.getContext('2d')!;
  const glassesImg = glassesCtx.createImageData(w, h);

  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const a = pixels[i + 3];

    if (a < 12) continue;

    const maxCh = Math.max(r, g, b);
    const minCh = Math.min(r, g, b);
    const sat = maxCh - minCh;

    // Color-key high-saturation red or blue/cyan 3D glasses pixels onto foreground Z-pop layer
    const isRedLens = r > 125 && r - Math.max(g, b) > 52;
    const isBlueLens = b > 125 && b - Math.max(r, g) > 52;

    if (isRedLens || isBlueLens) {
      glassesImg.data[i] = r;
      glassesImg.data[i + 1] = g;
      glassesImg.data[i + 2] = b;
      glassesImg.data[i + 3] = a;
      continue;
    }

    if (darkBackground) {
      // Strip near-white background so #000000 canvas shows through cleanly
      if (minCh > 215 && sat < 35) {
        continue;
      }

      // Remap dark line art / ink to crisp silver-white while keeping anti-aliased alpha
      if (maxCh < 120 && sat < 45) {
        const inkStrength = 1 - maxCh / 120;
        baseImg.data[i] = 232;
        baseImg.data[i + 1] = 238;
        baseImg.data[i + 2] = 245;
        baseImg.data[i + 3] = Math.round(a * Math.min(1, inkStrength * 1.25));
        continue;
      }
    }

    baseImg.data[i] = r;
    baseImg.data[i + 1] = g;
    baseImg.data[i + 2] = b;
    baseImg.data[i + 3] = a;
  }

  baseCtx.putImageData(baseImg, 0, 0);
  glassesCtx.putImageData(glassesImg, 0, 0);

  return { baseLayer: baseCanvas, glassesLayer: glassesCanvas };
}

function buildFallbackLogoLayers(darkBackground: boolean): {
  baseLayer: HTMLCanvasElement;
  glassesLayer: HTMLCanvasElement;
} {
  const w = 520;
  const h = 360;
  const ink = darkBackground ? '#e2e8f0' : '#0f172a';

  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = w;
  baseCanvas.height = h;
  const bCtx = baseCanvas.getContext('2d')!;

  bCtx.strokeStyle = ink;
  bCtx.lineWidth = 5;
  bCtx.beginPath();
  bCtx.arc(w / 2, h / 2 - 20, 126, 0, Math.PI * 2);
  bCtx.stroke();

  bCtx.fillStyle = ink;
  bCtx.font = 'bold 34px system-ui, -apple-system, sans-serif';
  bCtx.textAlign = 'center';
  bCtx.fillText('PHILA3D', w / 2, h / 2 + 64);

  const glassesCanvas = document.createElement('canvas');
  glassesCanvas.width = w;
  glassesCanvas.height = h;
  const gCtx = glassesCanvas.getContext('2d')!;

  const gy = h / 2 - 48;
  gCtx.lineWidth = 5;
  gCtx.strokeStyle = '#f8fafc';

  // Left red lens
  gCtx.fillStyle = '#ef4444';
  gCtx.fillRect(w / 2 - 84, gy, 72, 42);
  gCtx.strokeRect(w / 2 - 84, gy, 72, 42);

  // Bridge
  gCtx.beginPath();
  gCtx.moveTo(w / 2 - 12, gy + 14);
  gCtx.lineTo(w / 2 + 12, gy + 14);
  gCtx.stroke();

  // Right cyan/blue lens
  gCtx.fillStyle = '#0ea5e9';
  gCtx.fillRect(w / 2 + 12, gy, 72, 42);
  gCtx.strokeRect(w / 2 + 12, gy, 72, 42);

  return { baseLayer: baseCanvas, glassesLayer: glassesCanvas };
}

/**
 * Generates a calibrated multi-view 3D logo Quilt from a 2D PNG logo (such as the Phila3D
 * mark with red/blue 3D glasses), placing the red/blue glasses on a forward Z-pop layer
 * while keeping the portrait/ring at z = 0 on a #000000 dark background.
 */
export async function buildLogoSplashQuilt(
  logoDataUrl?: string,
  options: BuildLogoSplashOptions = {}
): Promise<HTMLCanvasElement> {
  const {
    viewCount = COLS * 6,
    aspectRatio = 16 / 9,
    glassesPopPx = 22,
    darkBackground = true,
    phaseOffset = 0,
    subtitle,
  } = options;

  const tileW = FRAME_WIDTH;
  const tileH = Math.floor(FRAME_WIDTH / aspectRatio);
  const rows = Math.ceil(viewCount / COLS);

  const loadedImg = logoDataUrl ? await loadLogoImage(logoDataUrl) : null;
  const { baseLayer, glassesLayer } = loadedImg
    ? separateLogoLayers(loadedImg, darkBackground)
    : buildFallbackLogoLayers(darkBackground);

  const maxLogoW = tileW * 0.62;
  const maxLogoH = tileH * (subtitle ? 0.66 : 0.76);
  const fitScale = Math.min(maxLogoW / baseLayer.width, maxLogoH / baseLayer.height);
  const drawW = Math.round(baseLayer.width * fitScale);
  const drawH = Math.round(baseLayer.height * fitScale);

  const quiltCanvas = document.createElement('canvas');
  quiltCanvas.width = COLS * tileW;
  quiltCanvas.height = rows * tileH;

  const ctx = quiltCanvas.getContext('2d')!;
  ctx.fillStyle = darkBackground ? '#000000' : '#ffffff';
  ctx.fillRect(0, 0, quiltCanvas.width, quiltCanvas.height);

  for (let i = 0; i < viewCount; i++) {
    const col = i % COLS;
    const row = rows - 1 - Math.floor(i / COLS);
    const originX = col * tileW;
    const originY = row * tileH;

    const norm = (viewCount > 1 ? i / (viewCount - 1) - 0.5 : 0) + phaseOffset;
    const glassesShiftX = -norm * glassesPopPx;

    const destX = originX + (tileW - drawW) / 2;
    const destY = originY + (tileH - drawH) / 2 - (subtitle ? 14 : 0);

    ctx.save();
    ctx.beginPath();
    ctx.rect(originX, originY, tileW, tileH);
    ctx.clip();

    // 1. Zero-parallax base mark (portrait, circular border, wordmark at z = 0)
    ctx.drawImage(baseLayer, destX, destY, drawW, drawH);

    // 2. Foreground Z-pop layer (red/blue 3D glasses stepping forward out of the screen)
    ctx.drawImage(glassesLayer, destX + glassesShiftX, destY, drawW, drawH);

    if (subtitle) {
      ctx.fillStyle = darkBackground ? '#94a3b8' : '#475569';
      ctx.font = '600 22px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(subtitle, originX + tileW / 2, originY + tileH - 32);
    }

    ctx.restore();
  }

  return quiltCanvas;
}

/**
 * Resolves finite video duration even for Chrome MediaRecorder blobs whose header
 * lacks duration metadata (video.duration === Infinity).
 */
function resolveVideoDuration(video: HTMLVideoElement): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) {
    return Promise.resolve(video.duration);
  }

  return new Promise<number>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('durationchange', onDurationReady);
      video.removeEventListener('timeupdate', onDurationReady);
      video.removeEventListener('seeked', onSeeked);
      const resolved =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : video.currentTime > 0
            ? video.currentTime
            : 3.0;
      resolve(resolved);
    };

    const onDurationReady = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        finish();
      }
    };

    const onSeeked = () => finish();

    video.addEventListener('durationchange', onDurationReady);
    video.addEventListener('timeupdate', onDurationReady);
    video.addEventListener('seeked', onSeeked);

    try {
      video.currentTime = 1e101;
    } catch {
      finish();
    }

    window.setTimeout(finish, 1500);
  });
}

/**
 * Decodes a video Blob/File into evenly spaced HTMLCanvasElement views within [trimStartSec, duration - trimEndSec].
 */
export async function extractFramesFromVideoBlob(
  videoBlob: Blob,
  options: {
    targetCount: number;
    trimStartSec?: number;
    trimEndSec?: number;
  }
): Promise<{ frames: HTMLCanvasElement[]; durationSec: number }> {
  const { targetCount, trimStartSec = 0, trimEndSec = 0 } = options;
  const url = URL.createObjectURL(videoBlob);

  try {
    const video = document.createElement('video');
    video.src = url;
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error('Unable to load recorded video metadata'));
    });

    const durationSec = await resolveVideoDuration(video);
    const safeStart = Math.min(Math.max(0, trimStartSec), Math.max(0, durationSec - 0.2));
    const safeEnd = Math.max(safeStart + 0.1, durationSec - Math.max(0, trimEndSec));
    const span = safeEnd - safeStart;

    const frames: HTMLCanvasElement[] = [];
    for (let i = 0; i < targetCount; i++) {
      const t = targetCount > 1 ? safeStart + (i / (targetCount - 1)) * span : safeStart;
      await seekVideo(video, t, durationSec);

      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 1920;
      canvas.height = video.videoHeight || 1080;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push(canvas);
    }

    return { frames, durationSec };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function seekVideo(
  video: HTMLVideoElement,
  timeSec: number,
  knownDuration?: number
): Promise<void> {
  return new Promise((resolve) => {
    const dur =
      knownDuration && Number.isFinite(knownDuration)
        ? knownDuration
        : Number.isFinite(video.duration)
          ? video.duration
          : 0;
    const target = Math.max(0, Math.min(timeSec, Math.max(0, dur - 0.01)));
    if (Math.abs(video.currentTime - target) < 0.005) {
      resolve();
      return;
    }
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = target;
  });
}