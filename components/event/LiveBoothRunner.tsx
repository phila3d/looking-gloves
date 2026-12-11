import { PrivacyType } from '@lookingglass/blocks.js';
import cls from 'classnames';
import React, { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';

import useBlocksAPI from '@/components/blocks/useBlocksAPI';
import { canvasToBlob, drawBlobToCanvas } from '@/utils/canvas';
import { COLS } from '@/utils/constant';
import {
  buildCaptureFileNames,
  EventCaptureRecord,
  EventConfig,
  getNextSequenceNumber,
  listCapturesForEvent,
  patchCapture,
  readFileFromEventDir,
  saveCapture,
  saveEvent,
  verifyDirectoryPermission,
  writeBlobToEventDir,
} from '@/utils/eventDb';
import { holoplayClient } from '@/utils/holoplay';
import {
  buildLogoSplashQuilt,
  buildQuiltCanvas,
  buildStatusSplashQuilt,
  canvasToPngBlob,
  extractFramesFromVideoBlob,
  getQuiltTileAspect,
} from '@/utils/quiltBuilder';

export interface LiveBoothRunnerProps {
  event: EventConfig;
  onExit: () => void;
  onEditCapture: (capture: EventCaptureRecord) => void;
}

type BoothStage = 'idle' | 'standby' | 'countdown' | 'capturing' | 'processing' | 'spotlight';

interface LoopEntry {
  id: string;
  label: string;
  canvas: HTMLCanvasElement;
  viewCount: number;
  isIntro: boolean;
}

function playBeep(freq = 880, durationMs = 140) {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.value = 0.15;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, durationMs);
  } catch {
    // Ignore audio context autoplay restrictions if muted
  }
}

export const LiveBoothRunner: FC<LiveBoothRunnerProps> = ({
  event: initialEvent,
  onExit,
  onEditCapture,
}) => {
  const { blocksClient, loggedIn } = useBlocksAPI();

  const [event, setEvent] = useState<EventConfig>(initialEvent);
  const [stage, setStage] = useState<BoothStage>('idle');
  const [countdown, setCountdown] = useState<number>(3);
  const [captureElapsedSec, setCaptureElapsedSec] = useState<number>(0);

  const [loopQueue, setLoopQueue] = useState<LoopEntry[]>([]);
  const [activeLoopIndex, setActiveLoopIndex] = useState<number>(0);
  const [captures, setCaptures] = useState<EventCaptureRecord[]>([]);
  const [spotlightCapture, setSpotlightCapture] = useState<EventCaptureRecord | null>(null);
  const [spotlightRemainingSec, setSpotlightRemainingSec] = useState<number>(0);
  const [logoSplashCanvas, setLogoSplashCanvas] = useState<HTMLCanvasElement | null>(null);

  const [showSafeGuides, setShowSafeGuides] = useState<boolean>(true);
  const [cameraReady, setCameraReady] = useState<boolean>(false);
  const [cameraResolution, setCameraResolution] = useState<string>('');
  const [folderGranted, setFolderGranted] = useState<boolean>(false);
  const [statusNote, setStatusNote] = useState<string>('Initializing booth...');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const capturingSplashRef = useRef<HTMLCanvasElement | null>(null);
  const processingSplashRef = useRef<HTMLCanvasElement | null>(null);

  // Pre-build 3D Z-pop status quilts once for instant display switching
  useEffect(() => {
    capturingSplashRef.current = buildStatusSplashQuilt(
      'Capturing hologram...',
      'Hold steady & look at the camera',
      {
        viewCount: event.targetFrameCount,
        aspectRatio: event.aspectRatio,
        popPx: 14,
        accentColor: '#38bdf8',
      }
    );
    processingSplashRef.current = buildStatusSplashQuilt(
      'Processing hologram...',
      'Stitching light-field views',
      {
        viewCount: event.targetFrameCount,
        aspectRatio: event.aspectRatio,
        popPx: 26,
        accentColor: '#a855f7',
      }
    );
  }, [event.targetFrameCount, event.aspectRatio]);

  // Pre-build calibrated 3D logo Quilt for standby screen and optional idle loop bumpers
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const quilt = await buildLogoSplashQuilt(event.logoDataUrl, {
        viewCount: event.targetFrameCount,
        aspectRatio: event.aspectRatio,
        glassesPopPx: event.logoGlassesPopPx ?? 22,
        darkBackground: event.logoDarkBackground ?? true,
        subtitle: event.name,
      });
      if (!cancelled) {
        setLogoSplashCanvas(quilt);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    event.logoDataUrl,
    event.targetFrameCount,
    event.aspectRatio,
    event.logoGlassesPopPx,
    event.logoDarkBackground,
    event.name,
  ]);

  const applyStandbyDisplay = useCallback(async () => {
    if ((event.standbyMode ?? 'logo') === 'black') {
      await holoplayClient.clearDisplay({ silent: true });
      return;
    }
    if (logoSplashCanvas) {
      await holoplayClient.showQuiltImage(logoSplashCanvas, event.targetFrameCount, {
        silent: true,
      });
    }
  }, [event.standbyMode, event.targetFrameCount, logoSplashCanvas]);

  // Interleave 3D logo Quilt into idle rotation every N guest captures if enabled
  const effectiveLoopQueue = useMemo(() => {
    if (!event.includeLogoInLoop || !logoSplashCanvas) {
      return loopQueue;
    }
    const everyN = Math.max(1, event.logoLoopEveryN || 4);
    const result: LoopEntry[] = [];
    let captureCounter = 0;

    for (const entry of loopQueue) {
      result.push(entry);
      if (!entry.isIntro) {
        captureCounter += 1;
        if (captureCounter % everyN === 0) {
          result.push({
            id: `logo_bumper_${captureCounter}`,
            label: '3D Brand Logo',
            canvas: logoSplashCanvas,
            viewCount: event.targetFrameCount,
            isIntro: true,
          });
        }
      }
    }
    return result;
  }, [
    loopQueue,
    event.includeLogoInLoop,
    event.logoLoopEveryN,
    event.targetFrameCount,
    logoSplashCanvas,
  ]);

  // Verify folder permission and hydrate loop queue from pinned intro assets + active captures
  const hydrateLoopQueue = useCallback(async () => {
    const ok = await verifyDirectoryPermission(event.dirHandle, false);
    setFolderGranted(ok);

    const savedCaptures = await listCapturesForEvent(event.id);
    const activeCaptures = savedCaptures.filter((c) => c.status === 'active');
    setCaptures(activeCaptures);

    if (!ok || !event.dirHandle) {
      setStatusNote('Folder write permission required before starting capture.');
      return;
    }

    const entries: LoopEntry[] = [];

    // 1. Pinned intro assets (Event Banner + legacy Kinect Quilts)
    for (const intro of event.pinnedIntroAssets) {
      try {
        const file = await readFileFromEventDir(event.dirHandle, intro.fileName);
        const canvas = await drawBlobToCanvas(file);
        entries.push({
          id: intro.id,
          label: intro.label,
          canvas,
          viewCount: intro.viewCount || event.targetFrameCount,
          isIntro: true,
        });
      } catch (err) {
        console.warn('Could not load pinned intro asset:', intro.fileName, err);
      }
    }

    // 2. Previously captured active event quilts
    for (const cap of activeCaptures) {
      try {
        const file = await readFileFromEventDir(event.dirHandle, cap.quiltFileName);
        const canvas = await drawBlobToCanvas(file);
        entries.push({
          id: cap.id,
          label: `#${String(cap.sequenceNumber).padStart(3, '0')}`,
          canvas,
          viewCount: cap.viewCount,
          isIntro: false,
        });
      } catch (err) {
        console.warn('Could not load saved quilt:', cap.quiltFileName, err);
      }
    }

    setLoopQueue(entries);
    setStatusNote(
      entries.length
        ? `Ready — ${entries.length} hologram(s) in rotation loop`
        : 'Standby — Press Capture or Spacebar to take first hologram'
    );
  }, [event]);

  useEffect(() => {
    hydrateLoopQueue();
  }, [hydrateLoopQueue]);

  // Open 4K30 camera stream (DJI Osmo Pocket 3)
  useEffect(() => {
    let cancelled = false;

    const startCamera = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            deviceId: event.cameraDeviceId ? { exact: event.cameraDeviceId } : undefined,
            width: { ideal: 3840, max: 3840 },
            height: { ideal: 2160, max: 2160 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          const track = stream.getVideoTracks()[0];
          const settings = track?.getSettings();
          setCameraResolution(
            settings?.width && settings?.height ? `${settings.width}×${settings.height}` : 'Live'
          );
          setCameraReady(true);
        }
      } catch (err) {
        console.error('Camera error:', err);
        toast.error('Unable to open camera feed. Check USB-C connection.');
      }
    };

    startCamera();

    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [event.cameraDeviceId]);

  // Idle rotation loop or standby screen on 16" Looking Glass
  useEffect(() => {
    if (stage === 'standby') {
      applyStandbyDisplay();
      return;
    }

    if (stage !== 'idle') return;

    if (effectiveLoopQueue.length === 0) {
      applyStandbyDisplay();
      return;
    }

    const currentEntry = effectiveLoopQueue[activeLoopIndex % effectiveLoopQueue.length];
    if (currentEntry) {
      holoplayClient.showQuiltImage(currentEntry.canvas, currentEntry.viewCount, { silent: true });
    }

    if (effectiveLoopQueue.length === 1) return;

    const timer = window.setInterval(() => {
      setActiveLoopIndex((prev) => (prev + 1) % effectiveLoopQueue.length);
    }, Math.max(3, event.idleLoopIntervalSec) * 1000);

    return () => window.clearInterval(timer);
  }, [stage, effectiveLoopQueue, activeLoopIndex, event.idleLoopIntervalSec, applyStandbyDisplay]);

  // Spotlight countdown timer
  useEffect(() => {
    if (stage !== 'spotlight') return;

    const timer = window.setInterval(() => {
      setSpotlightRemainingSec((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          setSpotlightCapture(null);
          setStage('idle');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [stage]);

  // Background Looking Glass Blocks upload (non-blocking)
  const queueBlocksUpload = useCallback(
    async (capture: EventCaptureRecord, quiltCanvas: HTMLCanvasElement) => {
      if (!loggedIn || !blocksClient) {
        await patchCapture(capture.id, {
          blocksSyncStatus: 'error',
          blocksError: 'Not logged in to Looking Glass Blocks when captured',
        });
        return;
      }

      await patchCapture(capture.id, { blocksSyncStatus: 'syncing', blocksError: undefined });
      try {
        const jpegBlob = await canvasToBlob(quiltCanvas, 0.92);
        const file = new File([jpegBlob], capture.quiltFileName.replace(/\.png$/, '.jpg'), {
          type: 'image/jpeg',
        });
        const rows = Math.ceil(capture.viewCount / COLS);
        const seqLabel = String(capture.sequenceNumber).padStart(3, '0');

        const hologram = await blocksClient.uploadAndCreateQuiltHologram(file, {
          isPublished: true,
          privacy: PrivacyType.Unlisted,
          title: `${event.name} #${seqLabel}`,
          description: `Captured live at ${event.name} with Looking Gloves AR`,
          aspectRatio: capture.aspectRatio,
          quiltCols: COLS,
          quiltRows: rows,
          quiltTileCount: capture.viewCount,
        });

        // Attach to selected event playlist if supported by the SDK instance
        if (event.blocksPlaylistId && hologram?.id) {
          const clientWithPlaylist = blocksClient as unknown as {
            addHologramToPlaylist?: (playlistId: string, hologramId: string) => Promise<unknown>;
          };
          await clientWithPlaylist.addHologramToPlaylist?.(event.blocksPlaylistId, hologram.id);
        }

        await patchCapture(capture.id, {
          blocksSyncStatus: 'synced',
          blocksHologramId: hologram?.id,
          blocksPermalink: hologram?.permalink,
          blocksError: undefined,
        });
      } catch (err) {
        console.error('Background Blocks upload failed:', err);
        await patchCapture(capture.id, {
          blocksSyncStatus: 'error',
          blocksError: err instanceof Error ? err.message : 'Blocks sync error',
        });
      }
    },
    [blocksClient, loggedIn, event.name, event.blocksPlaylistId]
  );

  // Run 3-2-1 countdown -> MediaRecorder pass -> Quilt stitch -> Disk archive -> Spotlight
  const triggerCaptureSequence = useCallback(async () => {
    if (stage !== 'idle' && stage !== 'standby') return;
    if (!streamRef.current || !cameraReady) {
      toast.error('Camera stream not ready.');
      return;
    }

    const granted = await verifyDirectoryPermission(event.dirHandle, true);
    setFolderGranted(granted);
    if (!granted || !event.dirHandle) {
      toast.error('Please grant folder write permission first.');
      return;
    }

    // 1. Countdown + "Capturing hologram..." subtle Z-pop splash on 16" display
    setStage('countdown');
    if (capturingSplashRef.current) {
      holoplayClient.showQuiltImage(capturingSplashRef.current, event.targetFrameCount, {
        silent: true,
      });
    }

    for (let c = 3; c >= 1; c--) {
      setCountdown(c);
      playBeep(660, 120);
      await new Promise((r) => setTimeout(r, 900));
    }
    playBeep(1040, 220);

    // 2. Record pass via MediaRecorder
    setStage('capturing');
    setCaptureElapsedSec(0);

    const mimeType = MediaRecorder.isTypeSupported('video/mp4;codecs=avc1')
      ? 'video/mp4;codecs=avc1'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
    const videoExt: 'mp4' | 'webm' = mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';

    const chunks: BlobPart[] = [];
    const recorder = new MediaRecorder(streamRef.current, {
      mimeType,
      videoBitsPerSecond: 25_000_000,
    });
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const startTime = performance.now();
    const progressTimer = window.setInterval(() => {
      setCaptureElapsedSec(Number(((performance.now() - startTime) / 1000).toFixed(1)));
    }, 100);

    const videoBlob = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        window.clearInterval(progressTimer);
        resolve(new Blob(chunks, { type: mimeType }));
      };
      recorder.start(200);
      window.setTimeout(() => {
        if (recorder.state !== 'inactive') recorder.stop();
      }, event.passDurationSec * 1000);
    });

    // 3. Switch 16" display to "Processing hologram..." (stronger forward Z-pop)
    setStage('processing');
    if (processingSplashRef.current) {
      holoplayClient.showQuiltImage(processingSplashRef.current, event.targetFrameCount, {
        silent: true,
      });
    }

    try {
      const seq = await getNextSequenceNumber(event.id);
      const { rawVideoFileName, quiltFileName } = buildCaptureFileNames(event.slug, seq, videoExt);

      // Write raw video immediately to disk
      await writeBlobToEventDir(event.dirHandle, rawVideoFileName, videoBlob);

      // Extract frames with auto-trim presets and stitch Quilt
      const { frames } = await extractFramesFromVideoBlob(videoBlob, {
        targetCount: event.targetFrameCount,
        trimStartSec: event.autoTrim ? event.trimStartSec : 0,
        trimEndSec: event.autoTrim ? event.trimEndSec : 0,
      });

      const effectiveAspect = getQuiltTileAspect(frames[0], event.cropRegion, event.aspectRatio);

      const quiltCanvas = buildQuiltCanvas(frames, {
        focus: event.lockConvergence ? event.convergenceOffset : 0,
        cropRegion: event.cropRegion,
        reverseOrder: event.reverseViewOrder,
        targetAspectRatio: event.aspectRatio,
      });

      const quiltPngBlob = await canvasToPngBlob(quiltCanvas);
      await writeBlobToEventDir(event.dirHandle, quiltFileName, quiltPngBlob