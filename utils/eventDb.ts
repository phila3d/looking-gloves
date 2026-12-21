import { Crop } from 'react-image-crop';

import { COLS } from '@/utils/constant';
import { DEFAULT_EVENT_PRINTER_CONFIG, EventPrinterConfig } from '@/utils/receiptCanvas';

const DB_NAME = 'looking_gloves_event_db';
const DB_VERSION = 1;
const EVENTS_STORE = 'events';
const CAPTURES_STORE = 'captures';

export const BLOCKS_TITLE_PREFIX_MAX_LEN = 18;
export const BLOCKS_TITLE_MAX_LEN = 32;

export interface DirectoryHandleWithPermissions extends FileSystemDirectoryHandle {
  queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

export interface PinnedIntroAsset {
  id: string;
  label: string;
  fileName: string;
  viewCount: number;
  aspectRatio: number;
}

export type StandbyMode = 'logo' | 'black';

export type CameraResolutionPreset = '4k' | '1080p';

export interface EventConfig {
  id: string;
  name: string; // e.g., "26th Annual NonDenominational Party"
  slug: string; // e.g., "nondenom26"
  createdAt: number;
  updatedAt: number;

  // Local archive folder handle persisted in IndexedDB
  dirHandle?: DirectoryHandleWithPermissions;
  dirName?: string;

  // Public event webpage URL for QR codes (e.g., "https://phila3d.com/events/2026nondenom")
  eventPageUrl?: string;

  // Looking Glass Blocks playlist target
  blocksPlaylistId?: string;
  blocksPlaylistTitle?: string;
  blocksTitlePrefix?: string; // Short prefix for Blocks 32-char title limit (max 18 chars)
  autoUploadToBlocks?: boolean; // Default true; when false, captures stay local until manually uploaded

  // Phomemo M02X thermal micro-printer settings
  printerConfig?: EventPrinterConfig;

  // Camera & framing calibration
  cameraDeviceId?: string;
  cameraResolution?: CameraResolutionPreset; // Defaults to '4k' (3840x2160)
  videoBitrateMbps?: number; // Defaults to 18 (18 Mbps)
  aspectRatio: number; // Default 16 / 9 for 16-inch Looking Glass
  targetFrameCount: number; // Default COLS * 6 = 48 views
  cropRegion?: Crop; // Saved react-image-crop box from setup
  reverseViewOrder: boolean;

  // Hybrid automation presets (booleans + numeric offsets)
  autoTrim: boolean;
  passDurationSec: number; // Total rail pass duration (e.g., 3.0s)
  trimStartSec: number; // Lead-in acceleration trim (e.g., 0.3s)
  trimEndSec: number; // Lead-out bumper trim (e.g., 0.3s)

  lockConvergence: boolean;
  convergenceOffset: number; // Zero-parallax focus value calibrated to floor mark

  // Display loop & spotlight timing
  idleLoopIntervalSec: number; // Dwell time per quilt in idle rotation (default 10s)
  spotlightDurationSec: number; // Instant spotlight hold for new capture (default 15s)

  // Event banner + legacy Kinect quilts pinned at index 0+
  pinnedIntroAssets: PinnedIntroAsset[];

  // Standby & 3D Logo Branding
  standbyMode: StandbyMode; // 'logo' (3D logo Quilt) | 'black' (#000000 blackout)
  logoDataUrl?: string; // Data URL of uploaded 2D logo PNG
  logoImageDataUrl?: string;
  logoFileName?: string;
  logoDarkBackground: boolean; // Default true (#000000 background)
  logoGlassesPopPx: number; // Default 22px forward Z-pop on red/blue glasses
  includeLogoInLoop: boolean; // Optional branded bumper inside idle rotation
  logoLoopEveryN: number; // Insert logo bumper every N captures (default 4)
}

export type CaptureLifecycleStatus = 'active' | 'pending' | 'discarded';
export type BlocksSyncStatus = 'pending' | 'syncing' | 'uploading' | 'synced' | 'error';

export interface EventCaptureRecord {
  id: string;
  eventId: string;
  sequenceNumber: number; // 1, 2, 3...
  createdAt: number;
  updatedAt: number;

  // Files written silently into EventConfig.dirHandle
  rawVideoFileName: string; // e.g., "nondenom26_001_raw.mp4"
  quiltFileName: string; // e.g., "nondenom26_001_quilt.png"
  durationSec?: number;
  viewCount: number;
  aspectRatio: number;

  // Per-capture overrides (updated if operator uses Review / Re-edit or Cancel & Edit)
  trimStartSec: number;
  trimEndSec: number;
  convergenceOffset: number;
  cropRegion?: Crop;
  reverseViewOrder: boolean;

  // Guest metadata & local follow-up notes
  blocksTitleAppend?: string; // Appended to public Blocks title (e.g., "Jeff and Sarah")
  blocksDescription?: string; // Public Blocks description (falls back to "Captured at {event.name}")
  privateNotes?: string; // Local-only notes (e.g., email/contact), never sent to Blocks

  status: CaptureLifecycleStatus;
  blocksSyncStatus: BlocksSyncStatus;
  blocksHologramId?: string;
  blocksPermalink?: string;
  blocksError?: string;
}

export function slugifyEventName(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'event'
  );
}

export function formatSequenceNumber(seq: number): string {
  return String(seq).padStart(3, '0');
}

export function buildCaptureFileNames(
  slug: string,
  seq: number,
  videoExt: 'mp4' | 'webm' = 'mp4'
) {
  const padded = formatSequenceNumber(seq);
  return {
    rawVideoFileName: `${slug}_${padded}_raw.${videoExt}`,
    quiltFileName: `${slug}_${padded}_quilt.png`,
  };
}

export function buildBlocksMetadata(
  eventName: string,
  sequenceNumber: number,
  capture?: Pick<EventCaptureRecord, 'blocksTitleAppend' | 'blocksDescription'>,
  blocksTitlePrefix?: string
): { title: string; description: string } {
  const rawPrefix = blocksTitlePrefix?.trim() || eventName.trim() || 'Event';
  const prefix = rawPrefix.slice(0, BLOCKS_TITLE_PREFIX_MAX_LEN).trimEnd();
  const seqLabel = String(Math.max(1, Math.floor(sequenceNumber || 1))).padStart(2, '0');
  const append = capture?.blocksTitleAppend?.trim();
  const desc = capture?.blocksDescription?.trim();

  const fullTitle = append ? `${prefix} ${seqLabel} ${append}` : `${prefix} ${seqLabel}`;

  const title =
    fullTitle.length > BLOCKS_TITLE_MAX_LEN
      ? fullTitle.slice(0, BLOCKS_TITLE_MAX_LEN).trimEnd()
      : fullTitle;

  return {
    title,
    description: desc || `Captured at ${eventName}`,
  };
}

export function createDefaultEventConfig(
  overrides: Partial<EventConfig> & { name: string }
): EventConfig {
  const now = Date.now();
  const id =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `evt_${now}_${Math.random().toString(36).slice(2, 8)}`;
  const slug = overrides.slug || slugifyEventName(overrides.name);

  return {
    id,
    slug,
    createdAt: now,
    updatedAt: now,
    eventPageUrl: overrides.eventPageUrl ?? `https://phila3d.com/events/${slug}`,
    autoUploadToBlocks: true,
    printerConfig: {
      ...DEFAULT_EVENT_PRINTER_CONFIG,
      ...(overrides.printerConfig || {}),
    },
    aspectRatio: 16 / 9,
    targetFrameCount: COLS * 6, // 48 views (8 cols x 6 rows)
    reverseViewOrder: false,
    autoTrim: true,
    passDurationSec: 31,
    trimStartSec: 0.3,
    trimEndSec: 0.3,
    lockConvergence: true,
    convergenceOffset: 0,
    idleLoopIntervalSec: 10,
    spotlightDurationSec: 15,
    pinnedIntroAssets: [],
    standbyMode: 'logo',
    logoDarkBackground: true,
    logoGlassesPopPx: 22,
    includeLogoInLoop: false,
    logoLoopEveryN: 4,
    logoImageDataUrl: undefined,
    cameraResolution: '4k',
    videoBitrateMbps: 18,
    ...overrides,
  };
}

function openEventDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB is unavailable in this environment.'));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(EVENTS_STORE)) {
        const eventsStore = db.createObjectStore(EVENTS_STORE, { keyPath: 'id' });
        eventsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(CAPTURES_STORE)) {
        const capturesStore = db.createObjectStore(CAPTURES_STORE, { keyPath: 'id' });
        capturesStore.createIndex('eventId', 'eventId', { unique: false });
        capturesStore.createIndex('eventId_seq', ['eventId', 'sequenceNumber'], { unique: true });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open Event IndexedDB.'));
  });
}

// --- Events CRUD ---

export async function listEvents(): Promise<EventConfig[]> {
  const db = await openEventDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(EVENTS_STORE, 'readonly');
    const store = tx.objectStore(EVENTS_STORE);
    const req = store.getAll();

    req.onsuccess = () => {
      const items = (req.result as EventConfig[]) || [];
      items.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getEvent(id: string): Promise<EventConfig | undefined> {
  const db = await openEventDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(EVENTS_STORE, 'readonly');
    const req = tx.objectStore(EVENTS_STORE).get(id);
    req.onsuccess = () => resolve(req.result as EventConfig | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function saveEvent(event: EventConfig): Promise<EventConfig> {
  const db = await openEventDb();
  const updated: EventConfig = { ...event, updatedAt: Date.now() };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(EVENTS_STORE, 'readwrite');
    const req = tx.objectStore(EVENTS_STORE).put(updated);
    req.onsuccess = () => resolve(updated);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteEvent(id: string): Promise<void> {
  const db = await openEventDb();
  const captures = await listCapturesForEvent(id);
  return new Promise((resolve, reject) => {
    const tx = db.transaction([EVENTS_STORE, CAPTURES_STORE], 'readwrite');
    tx.objectStore(EVENTS_STORE).delete(id);
    const captureStore = tx.objectStore(CAPTURES_STORE);
    for (const c of captures) {
      captureStore.delete(c.id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// --- Captures CRUD ---

export async function listCapturesForEvent(eventId: string): Promise<EventCaptureRecord[]> {
  const db = await openEventDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CAPTURES_STORE, 'readonly');
    const index = tx.objectStore(CAPTURES_STORE).index('eventId');
    const req = index.getAll(eventId);

    req.onsuccess = () => {
      const items = (req.result as EventCaptureRecord[]) || [];
      items.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getNextSequenceNumber(eventId: string): Promise<number> {
  const existing = await listCapturesForEvent(eventId);
  if (!existing.length) return 1;
  return Math.max(...existing.map((c) => c.sequenceNumber)) + 1;
}

export async function saveCapture(capture: EventCaptureRecord): Promise<EventCaptureRecord> {
  const db = await openEventDb();
  const updated: EventCaptureRecord = { ...capture, updatedAt: Date.now() };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CAPTURES_STORE, 'readwrite');
    const req = tx.objectStore(CAPTURES_STORE).put(updated);
    req.onsuccess = () => resolve(updated);
    req.onerror = () => reject(req.error);
  });
}

export async function patchCapture(
  id: string,
  patch: Partial<EventCaptureRecord>
): Promise<EventCaptureRecord | undefined> {
  const db = await openEventDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CAPTURES_STORE, 'readwrite');
    const store = tx.objectStore(CAPTURES_STORE);
    const getReq = store.get(id);

    getReq.onsuccess = () => {
      const existing = getReq.result as EventCaptureRecord | undefined;
      if (!existing) {
        resolve(undefined);
        return;
      }
      const next: EventCaptureRecord = { ...existing, ...patch, updatedAt: Date.now() };
      const putReq = store.put(next);
      putReq.onsuccess = () => resolve(next);
      putReq.onerror = () => reject(putReq.error);
    };
    getReq.onerror = () => reject(getReq.error);
  });
}

// --- File System Access API Helpers ---

export async function verifyDirectoryPermission(
  dirHandle?: DirectoryHandleWithPermissions,
  requestIfNeeded = false
): Promise<boolean> {
  if (!dirHandle) return false;
  try {
    if (dirHandle.queryPermission) {
      const current = await dirHandle.queryPermission({ mode: 'readwrite' });
      if (current === 'granted') return true;
    }
    if (requestIfNeeded && dirHandle.requestPermission) {
      const requested = await dirHandle.requestPermission({ mode: 'readwrite' });
      return requested === 'granted';
    }
    return false;
  } catch {
    return false;
  }
}

export async function writeBlobToEventDir(
  dirHandle: FileSystemDirectoryHandle,
  fileName: string,
  blob: Blob
): Promise<void> {
  const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
  const writable = await (
    fileHandle as unknown as {
      createWritable: () => Promise<{
        write: (data: Blob) => Promise<void>;
        close: () => Promise<void>;
      }>;
    }
  ).createWritable();
  await writable.write(blob);
  await writable.close();
}

export async function readFileFromEventDir(
  dirHandle: DirectoryHandleWithPermissions,
  fileName: string
): Promise<File> {
  const fileHandle = await dirHandle.getFileHandle(fileName, { create: false });
  return fileHandle.getFile();
}

// Silently mirrors capture metadata + privateNotes into {slug}_guestbook.json on disk
export async function syncGuestbookJsonToEventDir(event: EventConfig): Promise<void> {
  if (!event.dirHandle) return;
  try {
    const granted = await verifyDirectoryPermission(event.dirHandle, false);
    if (!granted) return;

    const captures = await listCapturesForEvent(event.id);
    const payload = {
      eventId: event.id,
      eventName: event.name,
      eventSlug: event.slug,
      eventPageUrl: event.eventPageUrl || null,
      exportedAt: new Date().toISOString(),
      _orientationValues: ['landscape', 'portrait', ''], // "" defaults to landscape
      captures: captures.map((c) => ({
        sequenceNumber: c.sequenceNumber,
        createdAt: new Date(c.createdAt).toISOString(),
        quiltFileName: c.quiltFileName,
        rawVideoFileName: c.rawVideoFileName,
        status: c.status,
        blocksSyncStatus: c.blocksSyncStatus,
        blocksHologramId: c.blocksHologramId || null,
        blocksPermalink: c.blocksPermalink || null,
        blocksTitleAppend: c.blocksTitleAppend || '',
        blocksDescription: c.blocksDescription || '',
        orientation:
          (c as EventCaptureRecord & { orientation?: string }).orientation ||
          (c.aspectRatio && c.aspectRatio < 1 ? 'portrait' : 'landscape'),
        privateNotes: c.privateNotes || '',
      })),
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    await writeBlobToEventDir(event.dirHandle, `${event.slug}_guestbook.json`, blob);
  } catch {
    // Non-blocking local backup
  }
}