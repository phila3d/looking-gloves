import { Crop } from 'react-image-crop';

import { COLS } from './constant';

const DB_NAME = 'looking-gloves-event-db';
const DB_VERSION = 1;
const EVENTS_STORE = 'events';
const CAPTURES_STORE = 'captures';

// Minimal augmentation for File System Access API permission methods in standard TS lib
export interface DirectoryHandleWithPermissions extends FileSystemDirectoryHandle {
  queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

export interface PinnedIntroAsset {
  id: string;
  label: string;
  fileName: string; // Stored inside the event's dirHandle folder (or uploaded inline)
  viewCount: number; // e.g., 48 for a standard 8x6 quilt
  aspectRatio: number; // e.g., 16 / 9
}

export type StandbyMode = 'logo' | 'black';

export interface EventConfig {
  id: string;
  name: string; // e.g., "26th Annual NonDenominational Party"
  slug: string; // e.g., "nondenom26"
  createdAt: number;
  updatedAt: number;

  // Local archive folder handle persisted in IndexedDB
  dirHandle?: DirectoryHandleWithPermissions;
  dirName?: string;

  // Looking Glass Blocks playlist target
  blocksPlaylistId?: string;
  blocksPlaylistTitle?: string;

  // Camera & framing calibration
  cameraDeviceId?: string;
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

  // Standby & 3D logo branding
  standbyMode: StandbyMode; // 'logo' | 'black' when paused, empty, or in manual standby
  logoDataUrl?: string; // Optional 2D PNG logo (e.g., Phila3D mark with red/blue 3D glasses)
  logoFileName?: string;
  logoGlassesPopPx: number; // Forward Z-pop parallax shift in px for red/blue 3D glasses
  logoDarkBackground: boolean; // Convert white background to #000000 & dark ink to silver/white
  includeLogoInLoop: boolean; // Insert 3D logo Quilt into idle rotation every N captures
  logoLoopEveryN: number; // Cadence in captures when includeLogoInLoop is true

  // Event banner + legacy Kinect quilts pinned at index 0+
  pinnedIntroAssets: PinnedIntroAsset[];
}

export type CaptureLifecycleStatus = 'active' | 'discarded';
export type BlocksSyncStatus = 'pending' | 'syncing' | 'synced' | 'error';

export interface EventCaptureRecord {
  id: string;
  eventId: string;
  sequenceNumber: number; // 1, 2, 3...
  createdAt: number;
  updatedAt: number;

  // Files written silently into EventConfig.dirHandle
  rawVideoFileName: string; // e.g., "nondenom26_001_raw.mp4"
  quiltFileName: string; // e.g., "nondenom26_001_quilt.png"
  viewCount: number;
  aspectRatio: number;

  // Per-capture overrides (updated if operator uses Review / Re-edit or Cancel & Edit)
  trimStartSec: number;
  trimEndSec: number;
  convergenceOffset: number;
  reverseViewOrder: boolean;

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

export function buildCaptureFileNames(slug: string, seq: number, videoExt: 'mp4' | 'webm' = 'mp4') {
  const padded = formatSequenceNumber(seq);
  return {
    rawVideoFileName: `${slug}_${padded}_raw.${videoExt}`,
    quiltFileName: `${slug}_${padded}_quilt.png`,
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

  return {
    id,
    name: overrides.name,
    slug: overrides.slug || slugifyEventName(overrides.name),
    createdAt: now,
    updatedAt: now,
    aspectRatio: 16 / 9,
    targetFrameCount: COLS * 6, // 48 views (8 cols x 6 rows)
    reverseViewOrder: false,
    autoTrim: true,
    passDurationSec: 3.0,
    trimStartSec: 0.3,
    trimEndSec: 0.3,
    lockConvergence: true,
    convergenceOffset: 0,
    idleLoopIntervalSec: 10,
    spotlightDurationSec: 15,
    standbyMode: 'logo',
    logoGlassesPopPx: 22,
    logoDarkBackground: true,
    includeLogoInLoop: false,
    logoLoopEveryN: 4,
    pinnedIntroAssets: [],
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