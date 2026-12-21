import React, { FC, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';

import useBlocksAPI from '@/components/blocks/useBlocksAPI';
import { PrinterConnectButton } from '@/components/event/PrinterControls';
import { COLS } from '@/utils/constant';
import {
  BLOCKS_TITLE_PREFIX_MAX_LEN,
  CameraResolutionPreset,
  createDefaultEventConfig,
  DirectoryHandleWithPermissions,
  EventConfig,
  PinnedIntroAsset,
  saveEvent,
  slugifyEventName,
  StandbyMode,
} from '@/utils/eventDb';
import { holoplayClient } from '@/utils/holoplay';
import { buildLogoSplashQuilt } from '@/utils/quiltBuilder';
import {
  DEFAULT_EVENT_PRINTER_CONFIG,
  EventPrinterConfig,
  SlipPhotoMode,
  StereoCropAspect,
  StereoViewOrder,
} from '@/utils/receiptCanvas';

export interface EventSetupFormProps {
  initialEvent?: EventConfig;
  onSaved: (saved: EventConfig) => void;
  onCancel?: () => void;
}

export const EventSetupForm: FC<EventSetupFormProps> = ({
  initialEvent,
  onSaved,
  onCancel,
}) => {
  const { loggedIn } = useBlocksAPI();

  const [name, setName] = useState(initialEvent?.name || '');
  const [slug, setSlug] = useState(initialEvent?.slug || '');
  const [slugTouched, setSlugTouched] = useState(Boolean(initialEvent?.slug));

  const [eventPageUrl, setEventPageUrl] = useState(
    initialEvent?.eventPageUrl ||
      (initialEvent?.slug ? `https://phila3d.com/events/${initialEvent.slug}` : '')
  );
  const [eventPageUrlTouched, setEventPageUrlTouched] = useState(
    Boolean(initialEvent?.eventPageUrl)
  );

  const [dirHandle, setDirHandle] = useState<DirectoryHandleWithPermissions | undefined>(
    initialEvent?.dirHandle
  );
  const [dirName, setDirName] = useState(initialEvent?.dirName || '');

  const [blocksPlaylistId, setBlocksPlaylistId] = useState(
    initialEvent?.blocksPlaylistId || ''
  );
  const [blocksTitlePrefix, setBlocksTitlePrefix] = useState(
    initialEvent?.blocksTitlePrefix || ''
  );

  // Phomemo M02X thermal micro-printer settings
  const [printerConfig, setPrinterConfig] = useState<EventPrinterConfig>(() => ({
    ...DEFAULT_EVENT_PRINTER_CONFIG,
    ...(initialEvent?.printerConfig || {}),
  }));

  // Camera & framing
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [cameraDeviceId, setCameraDeviceId] = useState(initialEvent?.cameraDeviceId || '');
  const [cameraResolution, setCameraResolution] = useState<CameraResolutionPreset>(
    initialEvent?.cameraResolution || '4k'
  );
  const [videoBitrateMbps, setVideoBitrateMbps] = useState<number>(
    initialEvent?.videoBitrateMbps || 18
  );
  const [streamInfo, setStreamInfo] = useState('');
  const [showSafeGuide916, setShowSafeGuide916] = useState(true);
  const [aspectRatio, setAspectRatio] = useState<number>(initialEvent?.aspectRatio || 16 / 9);
  const [reverseViewOrder, setReverseViewOrder] = useState<boolean>(
    initialEvent?.reverseViewOrder ?? false
  );

  // Hybrid automation presets (booleans + numeric offsets)
  const [autoTrim, setAutoTrim] = useState<boolean>(initialEvent?.autoTrim ?? true);
  const [passDurationSec, setPassDurationSec] = useState<number>(
    initialEvent?.passDurationSec ?? 31
  );
  const [trimStartSec, setTrimStartSec] = useState<number>(initialEvent?.trimStartSec ?? 0.3);
  const [trimEndSec, setTrimEndSec] = useState<number>(initialEvent?.trimEndSec ?? 0.3);

  const [lockConvergence, setLockConvergence] = useState<boolean>(
    initialEvent?.lockConvergence ?? true
  );
  const [convergenceOffset, setConvergenceOffset] = useState<number>(
    initialEvent?.convergenceOffset ?? 0
  );

  // Loop & spotlight timing
  const [idleLoopIntervalSec, setIdleLoopIntervalSec] = useState<number>(
    initialEvent?.idleLoopIntervalSec ?? 10
  );
  const [spotlightDurationSec, setSpotlightDurationSec] = useState<number>(
    initialEvent?.spotlightDurationSec ?? 15
  );

  // Standby & 3D logo branding
  const [standbyMode, setStandbyMode] = useState<StandbyMode>(
    initialEvent?.standbyMode ?? 'logo'
  );
  const [logoDataUrl, setLogoDataUrl] = useState<string | undefined>(
    initialEvent?.logoDataUrl
  );
  const [logoFileName, setLogoFileName] = useState<string | undefined>(
    initialEvent?.logoFileName
  );
  const [logoGlassesPopPx, setLogoGlassesPopPx] = useState<number>(
    initialEvent?.logoGlassesPopPx ?? 22
  );
  const [logoDarkBackground, setLogoDarkBackground] = useState<boolean>(
    initialEvent?.logoDarkBackground ?? true
  );
  const [includeLogoInLoop, setIncludeLogoInLoop] = useState<boolean>(
    initialEvent?.includeLogoInLoop ?? false
  );
  const [logoLoopEveryN, setLogoLoopEveryN] = useState<number>(
    initialEvent?.logoLoopEveryN ?? 4
  );

  // Pinned intro assets (banner + legacy Kinect quilts inside event folder)
  const [pinnedIntroAssets, setPinnedIntroAssets] = useState<PinnedIntroAsset[]>(
    initialEvent?.pinnedIntroAssets || []
  );
  const [newIntroLabel, setNewIntroLabel] = useState('');
  const [newIntroFileName, setNewIntroFileName] = useState('');
  const [newIntroViews, setNewIntroViews] = useState(48);

  const [saving, setSaving] = useState(false);
  const previewVideoRef = useRef<HTMLVideoElement>(null);

  const updatePrinterConfig = (patch: Partial<EventPrinterConfig>) => {
    setPrinterConfig((prev) => ({ ...prev, ...patch }));
  };

  // Auto-derive slug from Event Name until manually edited
  useEffect(() => {
    if (!slugTouched) {
      setSlug(slugifyEventName(name));
    }
  }, [name, slugTouched]);

  // Auto-derive default Event Webpage URL from slug until manually edited
  useEffect(() => {
    if (!eventPageUrlTouched) {
      const cleanSlug = slug.trim();
      setEventPageUrl(cleanSlug ? `https://phila3d.com/events/${cleanSlug}` : '');
    }
  }, [slug, eventPageUrlTouched]);

  // Enumerate cameras on mount
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (!navigator.mediaDevices?.enumerateDevices) return;
        const initialList = await navigator.mediaDevices.enumerateDevices();
        if (initialList.some((d) => d.kind === 'videoinput' && !d.label)) {
          const temp = await navigator.mediaDevices.getUserMedia({ video: true });
          temp.getTracks().forEach((t) => t.stop());
        }
        const list = await navigator.mediaDevices.enumerateDevices();
        const cams = list.filter((d) => d.kind === 'videoinput');
        if (!active) return;
        setDevices(cams);
        if (!cameraDeviceId && cams.length > 0) {
          const pocket3 = cams.find((d) => /osmo|pocket|dji/i.test(d.label)) || cams[0];
          setCameraDeviceId(pocket3.deviceId);
        }
      } catch {
        // User can still configure event before plugging camera in
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live camera preview stream (4K30 or 1080p30 based on preset)
  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;

    const targetWidth = cameraResolution === '1080p' ? 1920 : 3840;
    const targetHeight = cameraResolution === '1080p' ? 1080 : 2160;

    (async () => {
      if (!cameraDeviceId || !navigator.mediaDevices?.getUserMedia) return;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            deviceId: { exact: cameraDeviceId },
            width: { ideal: targetWidth },
            height: { ideal: targetHeight },
            frameRate: { ideal: 30 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const track = stream.getVideoTracks()[0];
        const settings = track.getSettings();
        const fpsLabel = settings.frameRate ? Math.round(settings.frameRate) : '?';
        setStreamInfo(`${settings.width || '?'}×${settings.height || '?'} @ ${fpsLabel}fps`);
        if (previewVideoRef.current) {
          previewVideoRef.current.srcObject = stream;
          await previewVideoRef.current.play().catch(() => {});
        }
      } catch {
        setStreamInfo('Camera offline / unavailable');
      }
    })();

    return () => {
      cancelled = true;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [cameraDeviceId, cameraResolution]);

  const handlePickDirectory = async () => {
    try {
      const picker = (window as unknown as {
        showDirectoryPicker?: (opts?: {
          mode?: 'read' | 'readwrite';
        }) => Promise<DirectoryHandleWithPermissions>;
      }).showDirectoryPicker;

      if (!picker) {
        toast.error('Your browser does not support File System Access API. Use Chrome or Edge.');
        return;
      }

      const handle = await picker({ mode: 'readwrite' });
      setDirHandle(handle);
      setDirName(handle.name);
      toast.success(`Archive folder linked: ${handle.name}`);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        toast.error('Could not open folder picker.');
      }
    }
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setLogoDataUrl(reader.result);
        setLogoFileName(file.name);
        toast.success(`Loaded 3D logo mark: ${file.name}`);
      }
    };
    reader.onerror = () => {
      toast.error('Failed to read logo image.');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleTestLogoOnDisplay = async () => {
    try {
      const viewCount = initialEvent?.targetFrameCount || COLS * 6;
      const quilt = await buildLogoSplashQuilt(logoDataUrl, {
        viewCount,
        aspectRatio,
        glassesPopPx: logoGlassesPopPx,
        darkBackground: logoDarkBackground,
        subtitle: name.trim() || undefined,
      });
      await holoplayClient.showQuiltImage(quilt, viewCount, { silent: true });
      toast.success('Pushed 3D logo Quilt to 16" display');
    } catch {
      toast.error('Could not render 3D logo Quilt.');
    }
  };

  const handleAddPinnedIntro = () => {
    if (!newIntroFileName.trim()) {
      toast.warn('Enter the Quilt filename located inside your event folder.');
      return;
    }
    const item: PinnedIntroAsset = {
      id: `intro_${Date.now()}`,
      label: newIntroLabel.trim() || newIntroFileName.trim(),
      fileName: newIntroFileName.trim(),
      viewCount: newIntroViews || 48,
      aspectRatio,
    };
    setPinnedIntroAssets((prev) => [...prev, item]);
    setNewIntroLabel('');
    setNewIntroFileName('');
  };

  const handleRemovePinnedIntro = (id: string) => {
    setPinnedIntroAssets((prev) => prev.filter((item) => item.id !== id));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.warn('Please enter an Event Name.');
      return;
    }

    setSaving(true);
    try {
      const base = initialEvent
        ? { ...initialEvent }
        : createDefaultEventConfig({ name: name.trim() });

      const config: EventConfig = {
        ...base,
        name: name.trim(),
        slug: slugifyEventName(slug || name),
        eventPageUrl: eventPageUrl.trim() || undefined,
        dirHandle,
        dirName,
        blocksPlaylistId: blocksPlaylistId.trim() || undefined,
        blocksTitlePrefix:
          blocksTitlePrefix.trim().slice(0, BLOCKS_TITLE_PREFIX_MAX_LEN) || undefined,
        printerConfig,
        cameraDeviceId: cameraDeviceId || undefined,
        cameraResolution,
        videoBitrateMbps,
        aspectRatio,
        reverseViewOrder,
        autoTrim,
        passDurationSec,
        trimStartSec,
        trimEndSec,
        lockConvergence,
        convergenceOffset,
        idleLoopIntervalSec,
        spotlightDurationSec,
        standbyMode,
        logoDataUrl,
        logoFileName,
        logoGlassesPopPx,
        logoDarkBackground,
        includeLogoInLoop,
        logoLoopEveryN,
        pinnedIntroAssets,
      };

      const saved = await saveEvent(config);
      toast.success(`Saved event "${saved.name}"`);
      onSaved(saved);
    } catch (err) {
      console.error('Failed to save event:', err);
      toast.error('Failed to save event to IndexedDB.');
    } finally {
      setSaving(false);
    }
  };

  const isFullSlipPreset =
    printerConfig.showHeader &&
    printerConfig.showCaption &&
    printerConfig.showQr &&
    printerConfig.showFooter;

  const isImageOnlyPreset =
    !printerConfig.showHeader &&
    !printerConfig.showCaption &&
    !printerConfig.showQr &&
    !printerConfig.showFooter;

  return (
    <form onSubmit={handleSubmit} className="w-full max-w-4xl flex flex-col gap-6 pb-10">
      <div className="flex items-center justify-between">
        <h2 className="m-0">
          {initialEvent ? `Edit Event: ${initialEvent.name}` : 'New Booth Event'}
        </h2>
        {onCancel && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
            ← Back to My Events
          </button>
        )}
      </div>

      {/* Section 1: Event Identity & Local Archive Folder */}
      <div className="p-5 bg-base-200/70 rounded-xl border border-base-300 flex flex-col gap-4">
        <h3 className="m-0 text-base font-bold">1. Event Identity &amp; Local Archive</h3>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="form-control">
            <label className="label font-semibold text-xs">Event Name</label>
            <input
              type="text"
              placeholder="26th Annual NonDenominational Party"
              className="input input-bordered w-full"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>

          <div className="form-control">
            <label className="label font-semibold text-xs">File Prefix / Slug</label>
            <input
              type="text"
              placeholder="nondenom26"
              className="input input-bordered w-full font-mono text-sm"
              value={slug}
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.target.value);
              }}
            />
            <span className="text-[11px] opacity-70 mt-1 font-mono">
              Saves as: {slug || 'event'}_001_raw.mp4 &amp; {slug || 'event'}_001_quilt.png
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
          <div className="form-control">
            <label className="label font-semibold text-xs">
              Local Archive Folder (Raw Video + Quilt PNGs)
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="btn btn-outline btn-primary btn-sm"
                onClick={handlePickDirectory}
              >
                📁 {dirName ? 'Change Folder' : 'Choose Save Folder'}
              </button>
              <span className="text-xs font-mono truncate opacity-80">
                {dirName ? `Selected: ${dirName}` : 'No folder selected yet'}
              </span>
            </div>
          </div>

          <div className="form-control">
            <label className="label font-semibold text-xs">
              Looking Glass Blocks Playlist ID (Optional)
              {!loggedIn && (
                <span className="badge badge-warning badge-xs ml-2">Log in to Blocks to sync</span>
              )}
            </label>
            <input
              type="text"
              placeholder="Paste target Blocks Playlist ID"
              className="input input-bordered input-sm w-full font-mono"
              value={blocksPlaylistId}
              onChange={(e) => setBlocksPlaylistId(e.target.value)}
            />
          </div>
        </div>

        <div className="form-control">
          <label className="label font-semibold text-xs">
            <span>Blocks Title Prefix (Max {BLOCKS_TITLE_PREFIX_MAX_LEN} chars)</span>
            <span className="font-mono opacity-70">
              {blocksTitlePrefix.length}/{BLOCKS_TITLE_PREFIX_MAX_LEN}
            </span>
          </label>
          <input
            type="text"
            maxLength={BLOCKS_TITLE_PREFIX_MAX_LEN}
            placeholder={(name.trim() || 'Rainbow Haus').slice(0, BLOCKS_TITLE_PREFIX_MAX_LEN)}
            className="input input-bordered input-sm w-full"
            value={blocksTitlePrefix}
            onChange={(e) =>
              setBlocksTitlePrefix(e.target.value.slice(0, BLOCKS_TITLE_PREFIX_MAX_LEN))
            }
          />
          <span className="text-[11px] opacity-70 mt-1 font-mono">
            Blocks preview:{' '}
            {(blocksTitlePrefix.trim() || name.trim() || 'Event')
              .slice(0, BLOCKS_TITLE_PREFIX_MAX_LEN)
              .trimEnd()}{' '}
            01 Jeff
          </span>
        </div>

        <div className="form-control">
          <label className="label font-semibold text-xs">
            Event Webpage URL (QR Code Target on Printed Slips)
          </label>
          <input
            type="url"
            placeholder="https://phila3d.com/events/2026nondenom"
            className="input input-bordered input-sm w-full font-mono"
            value={eventPageUrl}
            onChange={(e) => {
              setEventPageUrlTouched(true);
              setEventPageUrl(e.target.value);
            }}
          />
          <span className="text-[11px] opacity-70 mt-1 font-mono">
            Printed QR resolves to:{' '}
            {eventPageUrl.trim()
              ? `${eventPageUrl.trim().replace(/\/+$/, '')}/?h=<blocks-uuid>`
              : 'Direct Looking Glass Blocks permalink'}
          </span>
        </div>
      </div>

      {/* Section 2: Camera Source & Live Framing Preview */}
      <div className="p-5 bg-base-200/70 rounded-xl border border-base-300 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 text-base font-bold">2. Camera Source &amp; Framing Reticle</h3>
          {streamInfo && <span className="badge badge-info font-mono text-xs">{streamInfo}</span>}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="form-control md:col-span-2">
            <label className="label font-semibold text-xs">Webcam Input (DJI Osmo Pocket 3)</label>
            <select
              className="select select-bordered select-sm w-full"
              value={cameraDeviceId}
              onChange={(e) => setCameraDeviceId(e.target.value)}
            >
              <option value="">Select camera...</option>
              {devices.map((d, idx) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || `Camera ${idx + 1}`}
                </option>
              ))}
            </select>
          </div>

          <div className="form-control">
            <label className="label font-semibold text-xs">Target Display Aspect</label>
            <select
              className="select select-bordered select-sm w-full"
              value={aspectRatio}
              onChange={(e) => setAspectRatio(parseFloat(e.target.value))}
            >
              <option value={16 / 9}>16:9 Landscape (16&quot; Display)</option>
              <option value={9 / 16}>9:16 Portrait (Looking Glass Go)</option>
              <option value={3 / 4}>3:4 Portrait (Looking Glass Portrait)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="form-control">
            <label className="label font-semibold text-xs">Capture Resolution</label>
            <select
              className="select select-bordered select-sm w-full"
              value={cameraResolution}
              onChange={(e) => setCameraResolution(e.target.value as CameraResolutionPreset)}
            >
              <option value="4k">4K UHD (3840×2160 @ 30fps) — Default</option>
              <option value="1080p">1080p HD (1920×1080 @ 30fps) — Sharper Fast Rail</option>
            </select>
          </div>

          <div className="form-control">
            <label className="label font-semibold text-xs">Recording Bitrate</label>
            <select
              className="select select-bordered select-sm w-full"
              value={videoBitrateMbps}
              onChange={(e) => setVideoBitrateMbps(parseInt(e.target.value, 10) || 18)}
            >
              <option value={18}>18 Mbps — Default</option>
              <option value={25}>25 Mbps — High</option>
              <option value={30}>30 Mbps — Max (Recommended for Fast Rail)</option>
              <option value={40}>40 Mbps — Ultra</option>
            </select>
          </div>
        </div>

        {/* Live Video Preview with 16:9 + 9:16 Center-Safe Guide */}
        <div className="relative w-full max-w-2xl mx-auto aspect-video bg-black rounded-lg overflow-hidden border border-base-300">
          <video
            ref={previewVideoRef}
            muted
            playsInline
            className="w-full h-full object-contain"
          />

          {/* 9:16 Center-Safe Guide Overlay */}
          {showSafeGuide916 && Math.abs(aspectRatio - 16 / 9) < 0.01 && (
            <div
              className="absolute inset-y-0 left-1/2 -translate-x-1/2 border-2 border-dashed border-amber-400/75 pointer-events-none flex items-end justify-center pb-2"
              style={{ width: '31.64%' }}
            >
              <span className="bg-black/70 text-amber-300 text-[10px] font-mono px-1.5 py-0.5 rounded">
                9:16 Go Safe Zone
              </span>
            </div>
          )}

          {/* Edge buffer indicator (10% rail travel margin) */}
          <div className="absolute inset-y-4 inset-x-[10%] border border-sky-400/40 pointer-events-none" />
        </div>

        <div className="flex flex-wrap items-center gap-6 text-xs">
          <label className="cursor-pointer flex items-center gap-2 font-medium">
            <input
              type="checkbox"
              className="checkbox checkbox-xs checkbox-primary"
              checked={showSafeGuide916}
              onChange={(e) => setShowSafeGuide916(e.target.checked)}
            />
            <span>Show 9:16 Center-Safe Guide (for solo/duo Go reuse)</span>
          </label>

          <label className="cursor-pointer flex items-center gap-2 font-medium">
            <input
              type="checkbox"
              className="checkbox checkbox-xs checkbox-primary"
              checked={reverseViewOrder}
              onChange={(e) => setReverseViewOrder(e.target.checked)}
            />
            <span>Reverse View Order (Right-to-Left Rail Pass)</span>
          </label>
        </div>
      </div>

      {/* Section 3: Hybrid Automation & Timing Presets */}
      <div className="p-5 bg-base-200/70 rounded-xl border border-base-300 flex flex-col gap-4">
        <h3 className="m-0 text-base font-bold">3. Rail Timing, Convergence &amp; Display Loop</h3>

        {/* Auto-Trim Boolean + Offsets */}
        <div className="p-3 bg-base-100 rounded-lg border border-base-300 flex flex-col gap-3">
          <label className="cursor-pointer flex items-center justify-between">
            <span className="font-semibold text-sm">
              Auto-Trim Rail Pass (Skip acceleration &amp; end-stop bumps)
            </span>
            <input
              type="checkbox"
              className="toggle toggle-primary toggle-sm"
              checked={autoTrim}
              onChange={(e) => setAutoTrim(e.target.checked)}
            />
          </label>

          <div className="grid grid-cols-3 gap-3">
            <div className="form-control">
              <label className="label text-xs py-1">Sweep Duration (s)</label>
              <input
                type="number"
                step="0.1"
                min="1"
                max="60"
                className="input input-bordered input-sm font-mono"
                value={passDurationSec}
                onChange={(e) => setPassDurationSec(parseFloat(e.target.value) || 3.0)}
              />
            </div>
            <div className="form-control">
              <label className="label text-xs py-1">Trim Start (s)</label>
              <input
                type="number"
                step="0.05"
                min="0"
                max="5"
                disabled={!autoTrim}
                className="input input-bordered input-sm font-mono"
                value={trimStartSec}
                onChange={(e) => setTrimStartSec(parseFloat(e.target.value) || 0)}
              />
            </div>
            <div className="form-control">
              <label className="label text-xs py-1">Trim End (s)</label>
              <input
                type="number"
                step="0.05"
                min="0"
                max="5"
                disabled={!autoTrim}
                className="input input-bordered input-sm font-mono"
                value={trimEndSec}
                onChange={(e) => setTrimEndSec(parseFloat(e.target.value) || 0)}
              />
            </div>
          </div>
        </div>

        {/* Locked Convergence Boolean + Offset */}
        <div className="p-3 bg-base-100 rounded-lg border border-base-300 flex flex-col gap-2">
          <label className="cursor-pointer flex items-center justify-between">
            <span className="font-semibold text-sm">
              Lock Zero-Parallax Convergence (Calibrated to floor posing mark)
            </span>
            <input
              type="checkbox"
              className="toggle toggle-primary toggle-sm"
              checked={lockConvergence}
              onChange={(e) => setLockConvergence(e.target.checked)}
            />
          </label>

          <div className="flex items-center gap-3">
            <input
              type="range"
              className="range range-xs range-primary flex-1"
              min="-0.025"
              max="0.025"
              step="0.0001"
              disabled={!lockConvergence}
              value={convergenceOffset}
              onChange={(e) => setConvergenceOffset(parseFloat(e.target.value))}
            />
            <span className="font-mono text-xs w-20 text-right">
              {convergenceOffset.toFixed(4)}
            </span>
          </div>
        </div>

        {/* Loop Dwell & Spotlight Duration */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="form-control">
            <label className="label text-xs font-semibold">
              Idle Loop Dwell Time per Hologram (seconds)
            </label>
            <input
              type="number"
              min="2"
              max="120"
              className="input input-bordered input-sm font-mono"
              value={idleLoopIntervalSec}
              onChange={(e) => setIdleLoopIntervalSec(parseInt(e.target.value, 10) || 10)}
            />
          </div>

          <div className="form-control">
            <label className="label text-xs font-semibold">
              Instant Guest Spotlight Duration (seconds)
            </label>
            <input
              type="number"
              min="3"
              max="120"
              className="input input-bordered input-sm font-mono"
              value={spotlightDurationSec}
              onChange={(e) => setSpotlightDurationSec(parseInt(e.target.value, 10) || 15)}
            />
          </div>
        </div>
      </div>

      {/* Section 4: Standby Screen & 3D Logo Branding */}
      <div className="p-5 bg-base-200/70 rounded-xl border border-base-300 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="m-0 text-base font-bold">4. Standby Screen &amp; 3D Logo Branding</h3>
            <p className="text-xs opacity-75 m-0">
              Shown when the booth is paused, empty, or in manual standby—or inserted into the idle loop.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-xs btn-info btn-outline"
            onClick={handleTestLogoOnDisplay}
          >
            Test 3D Logo on 16&quot;
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
          <div className="form-control">
            <label className="label font-semibold text-xs">Standby Display Behavior</label>
            <select
              className="select select-bordered select-sm w-full"
              value={standbyMode}
              onChange={(e) => setStandbyMode(e.target.value as StandbyMode)}
            >
              <option value="logo">3D Branded Logo Quilt (with Z-pop 3D glasses)</option>
              <option value="black">Pure Black Screen (#000000)</option>
            </select>
          </div>

          <div className="form-control">
            <label className="label font-semibold text-xs">
              2D Logo PNG (Red/Blue 3D Glasses Auto-Pop)
            </label>
            <div className="flex items-center gap-2">
              <label className="btn btn-sm btn-outline btn-primary cursor-pointer">
                {logoDataUrl ? 'Replace Logo PNG' : 'Upload Logo PNG'}
                <input
                  type="file"
                  accept="image/png,image/webp,image/jpeg"
                  className="hidden"
                  onChange={handleLogoUpload}
                />
              </label>
              {logoDataUrl && (
                <button
                  type="button"
                  className="btn btn-xs btn-ghost text-error"
                  onClick={() => {
                    setLogoDataUrl(undefined);
                    setLogoFileName(undefined);
                  }}
                >
                  Clear
                </button>
              )}
              <span className="text-xs font-mono truncate opacity-75">
                {logoFileName || 'Using built-in Phila3D fallback mark'}
              </span>
            </div>
          </div>
        </div>

        {logoDataUrl && (
          <div className="flex items-center gap-3 p-2.5 bg-black rounded-lg border border-base-300">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={logoDataUrl}
              alt="Uploaded 3D logo mark"
              className="h-14 w-auto object-contain rounded bg-white/5 p-1"
            />
            <span className="text-xs text-slate-300">
              Red &amp; blue pixels are color-keyed forward into Z-space while the portrait/ring stays anchored at z = 0.
            </span>
          </div>
        )}

        <div className="p-3 bg-base-100 rounded-lg border border-base-300 flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold w-40">3D Glasses Z-Pop (px)</span>
            <input
              type="range"
              className="range range-xs range-primary flex-1"
              min="0"
              max="48"
              step="1"
              value={logoGlassesPopPx}
              onChange={(e) => setLogoGlassesPopPx(parseInt(e.target.value, 10))}
            />
            <span className="font-mono text-xs w-14 text-right">{logoGlassesPopPx}px</span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
            <label className="cursor-pointer flex items-center gap-2 font-medium">
              <input
                type="checkbox"
                className="checkbox checkbox-xs checkbox-primary"
                checked={logoDarkBackground}
                onChange={(e) => setLogoDarkBackground(e.target.checked)}
              />
              <span>Dark Background Mode (White bg → #000000, dark ink → silver/white)</span>
            </label>

            <div className="flex items-center gap-2">
              <label className="cursor-pointer flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs checkbox-primary"
                  checked={includeLogoInLoop}
                  onChange={(e) => setIncludeLogoInLoop(e.target.checked)}
                />
                <span>Insert 3D Logo in Idle Loop every</span>
              </label>
              <input
                type="number"
                min="1"
                max="50"
                disabled={!includeLogoInLoop}
                className="input input-bordered input-xs w-16 font-mono text-center"
                value={logoLoopEveryN}
                onChange={(e) => setLogoLoopEveryN(Math.max(1, parseInt(e.target.value, 10) || 4))}
              />
              <span>captures</span>
            </div>
          </div>
        </div>
      </div>

      {/* Section 5: Phomemo M02X Thermal Micro-Printer */}
      <div className="p-5 bg-base-200/70 rounded-xl border border-base-300 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="m-0 text-base font-bold">
              5. Phomemo M02X Thermal Micro-Printer (53mm / 48mm Print)
            </h3>
            <p className="text-xs opacity-75 m-0">
              Print instant takeaway slips with side-by-side 3D stereo pairs or single portraits plus a QR code to your event webpage.
            </p>
          </div>
          <PrinterConnectButton />
        </div>

        {/* Auto-print toggle */}
        <div className="p-3 bg-base-100 rounded-lg border border-base-300">
          <label className="cursor-pointer flex items-center justify-between gap-4">
            <div>
              <span className="font-semibold text-sm block">
                Auto-Print Slip When Capture Finalizes &amp; Syncs
              </span>
              <span className="text-[11px] opacity-70">
                Automatically prints once M02X is paired. You can always reprint or print 3D Image-Only cards manually from Spotlight or Review.
              </span>
            </div>
            <input
              type="checkbox"
              className="toggle toggle-primary toggle-sm"
              checked={printerConfig.autoPrintOnSync}
              onChange={(e) => updatePrinterConfig({ autoPrintOnSync: e.target.checked })}
            />
          </label>
        </div>

        {/* Image & Stereo Layout */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="form-control">
            <label className="label font-semibold text-xs">Slip Image Mode</label>
            <select
              className="select select-bordered select-sm w-full"
              value={printerConfig.photoMode}
              onChange={(e) =>
                updatePrinterConfig({ photoMode: e.target.value as SlipPhotoMode })
              }
            >
              <option value="stereo">Side-by-Side 3D Stereo</option>
              <option value="single">Single Photo (Center View)</option>
              <option value="none">No Photo (Compact QR Only)</option>
            </select>
          </div>

          {printerConfig.photoMode === 'stereo' && (
            <>
              <div className="form-control">
                <label className="label font-semibold text-xs">Free-View Eye Order</label>
                <select
                  className="select select-bordered select-sm w-full"
                  value={printerConfig.stereoOrder}
                  onChange={(e) =>
                    updatePrinterConfig({ stereoOrder: e.target.value as StereoViewOrder })
                  }
                >
                  <option value="parallel">Parallel (L | R) — Best for 48mm</option>
                  <option value="crosseye">Cross-Eyed (R | L)</option>
                </select>
              </div>

              <div className="form-control">
                <label className="label font-semibold text-xs">Stereo Frame Aspect</label>
                <select
                  className="select select-bordered select-sm w-full"
                  value={printerConfig.stereoCrop}
                  onChange={(e) =>
                    updatePrinterConfig({ stereoCrop: e.target.value as StereoCropAspect })
                  }
                >
                  <option value="1:1">1:1 Square (184×184 px/eye)</option>
                  <option value="4:5">4:5 Portrait (184×230 px/eye)</option>
                </select>
              </div>
            </>
          )}
        </div>

        {/* Stereo separation & photo dither tuning */}
        {printerConfig.photoMode !== 'none' && (
          <div className="p-3 bg-base-100 rounded-lg border border-base-300 flex flex-col gap-3">
            {printerConfig.photoMode === 'stereo' && (
              <>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-semibold w-44">
                    Stereo Separation ({printerConfig.stereoSeparationViews} views)
                  </span>
                  <input
                    type="range"
                    className="range range-xs range-primary flex-1"
                    min="2"
                    max="18"
                    step="1"
                    value={printerConfig.stereoSeparationViews}
                    onChange={(e) =>
                      updatePrinterConfig({
                        stereoSeparationViews: parseInt(e.target.value, 10) || 8,
                      })
                    }
                  />
                  <span className="font-mono text-xs w-14 text-right">
                    {printerConfig.stereoSeparationViews}v
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-6 text-xs">
                  <label className="cursor-pointer flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-xs checkbox-primary"
                      checked={printerConfig.showFusionDots}
                      onChange={(e) =>
                        updatePrinterConfig({ showFusionDots: e.target.checked })
                      }
                    />
                    <span>Fusion guide dots (• •)</span>
                  </label>
                  <label className="cursor-pointer flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-xs checkbox-primary"
                      checked={printerConfig.showStereoLabel}
                      onChange={(e) =>
                        updatePrinterConfig({ showStereoLabel: e.target.checked })
                      }
                    />
                    <span>Free-view caption line</span>
                  </label>
                </div>
              </>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold w-24">
                  Brightness ({printerConfig.brightness >= 0 ? '+' : ''}
                  {printerConfig.brightness})
                </span>
                <input
                  type="range"
                  className="range range-xs range-primary flex-1"
                  min="-60"
                  max="60"
                  step="1"
                  value={printerConfig.brightness}
                  onChange={(e) =>
                    updatePrinterConfig({ brightness: parseInt(e.target.value, 10) || 0 })
                  }
                />
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold w-24">
                  Contrast ({printerConfig.contrast.toFixed(2)})
                </span>
                <input
                  type="range"
                  className="range range-xs range-primary flex-1"
                  min="0.6"
                  max="2.0"
                  step="0.05"
                  value={printerConfig.contrast}
                  onChange={(e) =>
                    updatePrinterConfig({ contrast: parseFloat(e.target.value) || 1.2 })
                  }
                />
              </div>
            </div>
          </div>
        )}

        {/* Modular Slip Elements */}
        <div className="p-3 bg-base-100 rounded-lg border border-base-300 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold">Included Slip Elements</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className={`btn btn-xs ${isFullSlipPreset ? 'btn-primary' : 'btn-outline'}`}
                onClick={() =>
                  updatePrinterConfig({
                    showHeader: true,
                    showCaption: true,
                    showQr: true,
                    showFooter: true,
                    showStereoLabel: true,
                  })
                }
              >
                Full Event Slip
              </button>
              <button
                type="button"
                className={`btn btn-xs ${isImageOnlyPreset ? 'btn-primary' : 'btn-outline'}`}
                onClick={() =>
                  updatePrinterConfig({
                    photoMode: printerConfig.photoMode === 'none' ? 'stereo' : printerConfig.photoMode,
                    showHeader: false,
                    showCaption: false,
                    showQr: false,
                    showFooter: false,
                    showStereoLabel: false,
                  })
                }
              >
                Image-Only 3D Card
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs">
            <label className="cursor-pointer flex items-center gap-2 font-medium">
              <input
                type="checkbox"
                className="checkbox checkbox-xs checkbox-primary"
                checked={printerConfig.showHeader}
                onChange={(e) => updatePrinterConfig({ showHeader: e.target.checked })}
              />
              <span>Event Header</span>
            </label>
            <label className="cursor-pointer flex items-center gap-2 font-medium">
              <input
                type="checkbox"
                className="checkbox checkbox-xs checkbox-primary"
                checked={printerConfig.showCaption}
                onChange={(e) => updatePrinterConfig({ showCaption: e.target.checked })}
              />
              <span>Guest Name &amp; #</span>
            </label>
            <label className="cursor-pointer flex items-center gap-2 font-medium">
              <input
                type="checkbox"
                className="checkbox checkbox-xs checkbox-primary"
                checked={printerConfig.showQr}
                onChange={(e) => updatePrinterConfig({ showQr: e.target.checked })}
              />
              <span>QR Code</span>
            </label>
            <label className="cursor-pointer flex items-center gap-2 font-medium">
              <input
                type="checkbox"
                className="checkbox checkbox-xs checkbox-primary"
                checked={printerConfig.showFooter}
                onChange={(e) => updatePrinterConfig({ showFooter: e.target.checked })}
              />
              <span>Scan CTA / phila3d.com</span>
            </label>
          </div>
        </div>
      </div>

      {/* Section 6: Pinned Intro Loop Quilts (Event Banner + Legacy Kinect Clips) */}
      <div className="p-5 bg-base-200/70 rounded-xl border border-base-300 flex flex-col gap-3">
        <h3 className="m-0 text-base font-bold">
          6. Pinned Intro Loop Quilts (Banner &amp; Legacy Kinect)
        </h3>
        <p className="text-xs opacity-75 m-0">
          Reference pre-rendered Quilt PNGs inside your linked archive folder to keep them pinned at the start of the 16&quot; display rotation.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
          <input
            type="text"
            placeholder="Label (e.g., Party Banner)"
            className="input input-bordered input-sm"
            value={newIntroLabel}
            onChange={(e) => setNewIntroLabel(e.target.value)}
          />
          <input
            type="text"
            placeholder="Filename (e.g., banner_quilt.png)"
            className="input input-bordered input-sm font-mono"
            value={newIntroFileName}
            onChange={(e) => setNewIntroFileName(e.target.value)}
          />
          <input
            type="number"
            placeholder="Views (48)"
            className="input input-bordered input-sm font-mono"
            value={newIntroViews}
            onChange={(e) => setNewIntroViews(parseInt(e.target.value, 10) || 48)}
          />
          <button type="button" className="btn btn-sm btn-secondary" onClick={handleAddPinnedIntro}>
            + Pin to Loop
          </button>
        </div>

        {pinnedIntroAssets.length > 0 && (
          <div className="flex flex-col gap-1.5 mt-1">
            {pinnedIntroAssets.map((item, idx) => (
              <div
                key={item.id}
                className="flex items-center justify-between px-3 py-1.5 bg-base-100 rounded border border-base-300 text-xs"
              >
                <span>
                  <strong className="mr-2">#{idx + 1}</strong>
                  {item.label}{' '}
                  <span className="font-mono opacity-70">
                    ({item.fileName} • {item.viewCount} views)
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs text-error"
                  onClick={() => handleRemovePinnedIntro(item.id)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Submit */}
      <div className="flex justify-end gap-3">
        {onCancel && (
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn btn-success" disabled={saving}>
          {saving ? 'Saving...' : '💾 Save Event Configuration'}
        </button>
      </div>
    </form>
  );
};