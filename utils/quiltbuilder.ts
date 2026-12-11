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
 * Pure-canvas Quilt builder matching QuiltImage.tsx 1-to-1.
 */
export function buildQuiltCanvas(
  inputFrames: HTMLCanvasElement[],
  options: BuildQuiltOptions = {}
): HTMLCanvasElement {
  const { focus = 0, cropRegion, reverseOrder = false, targetAspectRatio = 16 / 9 } = options;
  const orderedFrames = reverseOrder ? [...inputFrames].reverse() : inputFrames;

  const firstFrame = orderedFrames[0];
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

  const frameHeight = Math.floor(FRAME_WIDTH / tileAspect);
  const rows = Math.ceil(orderedFrames.length / COLS);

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

    const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 3.0;
    const safeStart = Math.min(Math.max(0, trimStartSec), Math.max(0, durationSec - 0.2));
    const safeEnd = Math.max(safeStart + 0.1, durationSec - Math.max(0, trimEndSec));
    const span = safeEnd - safeStart;

    const frames: HTMLCanvasElement[] = [];
    for (let i = 0; i < targetCount; i++) {
      const t = targetCount > 1 ? safeStart + (i / (targetCount - 1)) * span : safeStart;
      await seekVideo(video, t);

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

function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve) => {
    const target = Math.max(0, Math.min(timeSec, Math.max(0, (video.duration || 0) - 0.01)));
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