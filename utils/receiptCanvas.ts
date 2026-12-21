import qrcode from 'qrcode-generator';

import { COLS } from '@/utils/constant';
import { PHOMEMO_PRINT_WIDTH } from '@/utils/phomemoPrinter';

export type SlipPhotoMode = 'stereo' | 'single' | 'none';
export type StereoViewOrder = 'parallel' | 'crosseye';
export type StereoCropAspect = '1:1' | '4:5';

export interface EventPrinterConfig {
  autoPrintOnSync: boolean;
  photoMode: SlipPhotoMode;
  stereoOrder: StereoViewOrder;
  stereoCrop: StereoCropAspect;
  stereoSeparationViews: number;
  showFusionDots: boolean;
  showStereoLabel: boolean;
  showHeader: boolean;
  showCaption: boolean;
  showQr: boolean;
  showFooter: boolean;
  brightness: number;
  contrast: number;
  bleChunkDelayMs: number;
  anchorY: number; // 0 = top, 0.5 = center, 1 = bottom
}

export const DEFAULT_EVENT_PRINTER_CONFIG: EventPrinterConfig = {
  autoPrintOnSync: false,
  photoMode: 'stereo',
  stereoOrder: 'parallel',
  stereoCrop: '1:1',
  stereoSeparationViews: 8,
  showFusionDots: true,
  showStereoLabel: true,
  showHeader: true,
  showCaption: true,
  showQr: true,
  showFooter: true,
  brightness: 8,
  contrast: 1.2,
  bleChunkDelayMs: 20,
  anchorY: 0.2,
};

export interface RenderReceiptOptions {
  eventName: string;
  eventPageUrl?: string;
  sequenceNumber: number;
  blocksTitleAppend?: string;
  blocksPermalink?: string;
  quiltSource?: HTMLCanvasElement | HTMLImageElement | null;
  viewCount?: number;
  quiltCols?: number;
  printerConfig?: Partial<EventPrinterConfig>;
  imageOnly?: boolean;
}

const STEREO_MARGIN = 6;
const STEREO_GAP = 4;
const EYE_WIDTH = (PHOMEMO_PRINT_WIDTH - STEREO_MARGIN * 2 - STEREO_GAP) / 2; // 184px

export function extractBlocksEmbedSlug(blocksPermalink?: string): string {
  if (!blocksPermalink) return '';
  const trimmed = blocksPermalink.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const parts = trimmed.split('/');
  const last = parts[parts.length - 1] || '';
  return last.split('?')[0] || '';
}

export function buildSlipTargetUrl(eventPageUrl?: string, blocksPermalink?: string): string {
  const base = (eventPageUrl || '').trim().replace(/\/+$/, '');
  const uuid = extractBlocksEmbedSlug(blocksPermalink);
  if (base && uuid) return `${base}/?h=${encodeURIComponent(uuid)}`;
  if (base) return base;
  if (blocksPermalink?.trim()) return blocksPermalink.trim();
  return 'https://phila3d.com';
}

export function buildSlipCaption(blocksTitleAppend: string | undefined, sequenceNumber: number): string {
  const cleanTitle = (blocksTitleAppend || '').trim();
  const num = Math.max(1, Math.floor(sequenceNumber || 1));
  return `${cleanTitle || '3D Light-Field Capture'} - #${num}`;
}

export function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function getSourceDimensions(src: HTMLCanvasElement | HTMLImageElement): { w: number; h: number } {
  if (src instanceof HTMLCanvasElement) {
    return { w: src.width, h: src.height };
  }
  return { w: src.naturalWidth || src.width, h: src.naturalHeight || src.height };
}

function getQuiltTileRect(
  src: HTMLCanvasElement | HTMLImageElement,
  viewIdx: number,
  cols: number,
  rows: number
) {
  const { w, h } = getSourceDimensions(src);
  const col = viewIdx % cols;
  const rowFromBottom = Math.floor(viewIdx / cols);
  const canvasRow = rows - 1 - rowFromBottom;
  const tileW = w / cols;
  const tileH = h / rows;
  return {
    sx: col * tileW,
    sy: canvasRow * tileH,
    sw: tileW,
    sh: tileH,
  };
}

function drawCoverCropped(
  ctx: CanvasRenderingContext2D,
  src: HTMLCanvasElement | HTMLImageElement,
  srcRect: { sx: number; sy: number; sw: number; sh: number },
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  anchorY = 0.5
): void {
  let { sx, sy, sw, sh } = srcRect;
  const srcAspect = sw / sh;
  const dstAspect = dw / dh;
  const clampedAnchorY = Math.max(0, Math.min(1, anchorY));

  if (srcAspect > dstAspect) {
    const newSw = sh * dstAspect;
    sx += (sw - newSw) / 2;
    sw = newSw;
  } else {
    const newSh = sw / dstAspect;
    sy += (sh - newSh) * clampedAnchorY;
    sh = newSh;
  }
  ctx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const test = current ? `${current} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = w;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

// Run independently per eye panel so halftone diffusion never bleeds across the center seam
function applyAtkinsonDither(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  brightness: number,
  contrast: number
): void {
  const imgData = ctx.getImageData(x, y, w, h);
  const d = imgData.data;
  const gray = new Float32Array(w * h);

  for (let i = 0; i < w * h; i++) {
    const lum = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    const adj = (lum - 128) * contrast + 128 + brightness;
    gray[i] = Math.max(0, Math.min(255, adj));
  }

  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const idx = py * w + px;
      const oldVal = gray[idx];
      const newVal = oldVal < 128 ? 0 : 255;
      gray[idx] = newVal;
      const err = (oldVal - newVal) / 8;

      const spread: Array<[number, number]> = [
        [px + 1, py],
        [px + 2, py],
        [px - 1, py + 1],
        [px, py + 1],
        [px + 1, py + 1],
        [px, py + 2],
      ];
      for (const [nx, ny] of spread) {
        if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
          gray[ny * w + nx] += err;
        }
      }
    }
  }

  for (let i = 0; i < w * h; i++) {
    const v = gray[i] < 128 ? 0 : 255;
    d[i * 4] = v;
    d[i * 4 + 1] = v;
    d[i * 4 + 2] = v;
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(imgData, x, y);
}

export function renderReceiptCanvas(options: RenderReceiptOptions): HTMLCanvasElement {
  const cfg: EventPrinterConfig = {
    ...DEFAULT_EVENT_PRINTER_CONFIG,
    ...(options.printerConfig || {}),
  };

  const photoMode: SlipPhotoMode =
    options.imageOnly && cfg.photoMode === 'none' ? 'stereo' : cfg.photoMode;

  const hasImage = Boolean(options.quiltSource) && photoMode !== 'none';
  const isStereo = hasImage && photoMode === 'stereo';
  const isSingle = hasImage && photoMode === 'single';

  const incHeader = !options.imageOnly && cfg.showHeader;
  const incCaption = !options.imageOnly && cfg.showCaption;
  const incQr = !options.imageOnly && cfg.showQr;
  const incFooter = !options.imageOnly && cfg.showFooter;
  const showDots = isStereo && cfg.showFusionDots;
  const showStereoTag = isStereo && !options.imageOnly && cfg.showStereoLabel;

  const url = buildSlipTargetUrl(options.eventPageUrl, options.blocksPermalink);
  const captionText = buildSlipCaption(options.blocksTitleAppend, options.sequenceNumber);

  let qr: ReturnType<typeof qrcode> | null = null;
  let modCount = 0;
  let cellSize = 0;
  let qrPx = 0;

  if (incQr) {
    qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    modCount = qr.getModuleCount();
    cellSize = Math.max(4, Math.floor(296 / modCount));
    qrPx = modCount * cellSize;
  }

  const canvas = document.createElement('canvas');
  canvas.width = PHOMEMO_PRINT_WIDTH;
  canvas.height = 100;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Failed to initialize 2D context for thermal slip.');
  }

  ctx.font = '800 22px system-ui, -apple-system, sans-serif';
  const eventLines = incHeader ? wrapLines(ctx, options.eventName.trim() || 'Phila3D Event', 348) : [];

  ctx.font = '800 20px system-ui, -apple-system, sans-serif';
  const captionLines = incCaption ? wrapLines(ctx, captionText, 356) : [];

  const singleW = 352;
  const singleH = 198;
  const eyeW = EYE_WIDTH;
  const eyeH = cfg.stereoCrop === '4:5' ? Math.round((eyeW * 5) / 4) : eyeW;

  let y = 14;
  const headerY = y;
  if (incHeader) {
    y += 22;
    y += eventLines.length * 26 + 8;
  }

  const dotsY = y;
  if (showDots) y += 20;

  const photoY = y;
  if (isStereo) {
    y += eyeH + (showStereoTag ? 24 : 10);
  } else if (isSingle) {
    y += singleH + 10;
  }

  const captionY = y;
  if (incCaption) {
    y += captionLines.length * 25 + 12;
  }

  const qrY = y;
  if (incQr) {
    y += qrPx + 14;
  }

  const footY = y;
  if (incFooter) {
    y += 50;
  }

  canvas.height = Math.max(64, y + 10);

  // White background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, PHOMEMO_PRINT_WIDTH, canvas.height);
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  if (incHeader) {
    ctx.font = '900 14px system-ui, -apple-system, sans-serif';
    ctx.fillText('PHILA3D HOLOGRAM BOOTH', PHOMEMO_PRINT_WIDTH / 2, headerY);

    ctx.font = '800 22px system-ui, -apple-system, sans-serif';
    let curY = headerY + 24;
    for (const line of eventLines) {
      ctx.fillText(line, PHOMEMO_PRINT_WIDTH / 2, curY);
      curY += 26;
    }
  }

  const cols = options.quiltCols || COLS;
  const viewCount = Math.max(1, options.viewCount || cols * 6);
  const rows = Math.max(1, Math.ceil(viewCount / cols));

  if (isStereo && options.quiltSource) {
    const sep = Math.max(1, Math.min(viewCount - 1, Math.round(cfg.stereoSeparationViews || 8)));
    const leftIdx = Math.max(0, Math.floor((viewCount - 1 - sep) / 2));
    const rightIdx = Math.min(viewCount - 1, leftIdx + sep);

    const leftPanelX = STEREO_MARGIN;
    const rightPanelX = STEREO_MARGIN + eyeW + STEREO_GAP;

    if (showDots) {
      ctx.fillStyle = '#000000';
      const dotCy = dotsY + 9;
      ctx.beginPath();
      ctx.arc(leftPanelX + eyeW / 2, dotCy, 5, 0, Math.PI * 2);
      ctx.arc(rightPanelX + eyeW / 2, dotCy, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    const parallel = cfg.stereoOrder === 'parallel';
    const panels = [
      { px: leftPanelX, viewIdx: parallel ? leftIdx : rightIdx },
      { px: rightPanelX, viewIdx: parallel ? rightIdx : leftIdx },
    ];

    for (const panel of panels) {
      const srcRect = getQuiltTileRect(options.quiltSource, panel.viewIdx, cols, rows);
      drawCoverCropped(ctx, options.quiltSource, srcRect, panel.px, photoY, eyeW, eyeH, cfg.anchorY);
      applyAtkinsonDither(ctx, panel.px, photoY, eyeW, eyeH, cfg.brightness, cfg.contrast);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.strokeRect(panel.px + 1, photoY + 1, eyeW - 2, eyeH - 2);
    }

    if (showStereoTag) {
      ctx.fillStyle = '#000000';
      ctx.font = '800 13px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const tag = parallel
        ? '3D FREE-VIEW (PARALLEL: RELAX EYES)'
        : '3D FREE-VIEW (CROSS-EYED)';
      ctx.fillText(tag, PHOMEMO_PRINT_WIDTH / 2, photoY + eyeH + 6);
    }
  } else if (isSingle && options.quiltSource) {
    const px = (PHOMEMO_PRINT_WIDTH - singleW) / 2;
    const centerIdx = Math.floor(viewCount / 2);
    const srcRect = getQuiltTileRect(options.quiltSource, centerIdx, cols, rows);
    drawCoverCropped(ctx, options.quiltSource, srcRect, px, photoY, singleW, singleH, cfg.anchorY);
    applyAtkinsonDither(ctx, px, photoY, singleW, singleH, cfg.brightness, cfg.contrast);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2;
    ctx.strokeRect(px + 1, photoY + 1, singleW - 2, singleH - 2);
  }

  if (incCaption) {
    ctx.fillStyle = '#000000';
    ctx.font = '800 20px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    let capY = captionY;
    for (const line of captionLines) {
      ctx.fillText(line, PHOMEMO_PRINT_WIDTH / 2, capY);
      capY += 25;
    }
  }

  if (incQr && qr) {
    const qrX = Math.floor((PHOMEMO_PRINT_WIDTH - qrPx) / 2);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < modCount; r++) {
      for (let col = 0; col < modCount; col++) {
        if (qr.isDark(r, col)) {
          ctx.fillRect(qrX + col * cellSize, qrY + r * cellSize, cellSize, cellSize);
        }
      }
    }
  }

  if (incFooter) {
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = '800 17px system-ui, -apple-system, sans-serif';
    ctx.fillText(
      incQr ? 'SCAN FOR YOUR 3D HOLOGRAM' : 'PHILA3D // 3D STEREO CARD',
      PHOMEMO_PRINT_WIDTH / 2,
      footY
    );
    ctx.font = 'bold 14px monospace';
    ctx.fillText('phila3d.com', PHOMEMO_PRINT_WIDTH / 2, footY + 24);
  }

  // Final crisp 1-bit threshold (already-dithered 0/255 pixels remain untouched)
  const fullData = ctx.getImageData(0, 0, PHOMEMO_PRINT_WIDTH, canvas.height);
  const fd = fullData.data;
  for (let i = 0; i < fd.length; i += 4) {
    const lum = 0.299 * fd[i] + 0.587 * fd[i + 1] + 0.114 * fd[i + 2];
    const v = lum < 160 ? 0 : 255;
    fd[i] = v;
    fd[i + 1] = v;
    fd[i + 2] = v;
    fd[i + 3] = 255;
  }
  ctx.putImageData(fullData, 0, 0);

  return canvas;
}