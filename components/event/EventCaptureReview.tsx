import { PrivacyType } from '@lookingglass/blocks.js';
import cls from 'classnames';
import React, { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';

import useBlocksAPI from '@/components/blocks/useBlocksAPI';
import { useSequence } from '@/components/editor/useSequence';
import { PrinterConnectButton, PrintSlipButton } from '@/components/event/PrinterControls';
import { LightFieldCropEditor } from '@/components/processors/LightFieldCropEditor';
import { LightFieldFocusEditor } from '@/components/processors/LightFieldFocusEditor';
import {
  VideoFramesExtractor,
  VideoFramesExtractorHandle,
} from '@/components/processors/VideoFramesExtractor';
import { addHologramToPlaylist } from '@/utils/blocksPlaylist';
import { canvasToBlob, drawBlobToCanvas } from '@/utils/canvas';
import { COLS } from '@/utils/constant';
import {
  buildBlocksMetadata,
  EventCaptureRecord,
  EventConfig,
  listCapturesForEvent,
  patchCapture,
  readFileFromEventDir,
  syncGuestbookJsonToEventDir,
  verifyDirectoryPermission,
  writeBlobToEventDir,
} from '@/utils/eventDb';
import { holoplayClient } from '@/utils/holoplay';
import { getPhomemoPrinterState, printCanvasToPhomemo } from '@/utils/phomemoPrinter';
import {
  buildQuiltCanvas,
  buildStatusSplashQuilt,
  canvasToPngBlob,
  getQuiltTileAspect,
} from '@/utils/quiltBuilder';
import {
  loadImageFromBlob,
  renderReceiptCanvas,
  RenderReceiptOptions,
} from '@/utils/receiptCanvas';

export interface EventCaptureReviewProps {
  event: EventConfig;
  initialCapture?: EventCaptureRecord;
  onBack: () => void;
  onFinalized?: (capture: EventCaptureRecord) => void;
}

function releaseCanvas(canvas: HTMLCanvasElement | null | undefined) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

function getThumbFileName(quiltFileName: string): string {
  if (/_quilt\.png$/i.test(quiltFileName)) {
    return quiltFileName.replace(/_quilt\.png$/i, '_thumb.jpg');
  }
  return `${quiltFileName}.thumb.jpg`;
}

async function createThumbBlobFromCanvas(
  source: HTMLCanvasElement,
  maxWidth = 360
): Promise<Blob> {
  const scale = Math.min(1, maxWidth / Math.max(1, source.width));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = w;
  thumbCanvas.height = h;
  try {
    const ctx = thumbCanvas.getContext('2d')!;
    ctx.drawImage(source, 0, 0, w, h);
    return await canvasToBlob(thumbCanvas, 0.78);
  } finally {
    releaseCanvas(thumbCanvas);
  }
}

async function createThumbBlobFromQuiltFile(
  file: Blob,
  viewCount: number,
  maxWidth = 360
): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = (err) => reject(err);
      el.src = url;
    });

    const safeViews = Math.max(1, viewCount || COLS * 6);
    const rows = Math.max(1, Math.ceil(safeViews / COLS));
    const tileW = img.naturalWidth / COLS;
    const tileH = img.naturalHeight / rows;
    const mid = Math.floor(safeViews / 2);
    const col = mid % COLS;
    const row = rows - 1 - Math.floor(mid / COLS);

    const targetW = Math.min(maxWidth, Math.max(1, Math.round(tileW)));
    const targetH = Math.max(1, Math.round((targetW * tileH) / Math.max(1, tileW)));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    try {
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, col * tileW, row * tileH, tileW, tileH, 0, 0, targetW, targetH);
      return await canvasToBlob(canvas, 0.78);
    } finally {
      releaseCanvas(canvas);
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const EventCaptureReview: FC<EventCaptureReviewProps> = ({
  event,
  initialCapture,
  onBack,
  onFinalized,
}) => {
  const { blocksClient, loggedIn } = useBlocksAPI();
  const {
    frames,
    setSourceFrames,
    setFrames,
    setRange,
    focus,
    setFocus,
    cropRegion,
    setCropRegion,
    setEnforceOrder,
    reset,
  } = useSequence();

  const [allCaptures, setAllCaptures] = useState<EventCaptureRecord[]>([]);
  const [showDiscarded, setShowDiscarded] = useState<boolean>(false);
  const [selectedCapture, setSelectedCapture] = useState<EventCaptureRecord | undefined>(
    initialCapture
  );
  const [rawVideoFile, setRawVideoFile] = useState<File | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [activeDisplayId, setActiveDisplayId] = useState<string | null>(null);
  const [uploadingCaptureId, setUploadingCaptureId] = useState<string | null>(null);

  // Minimized when arriving directly from a live capture; maximized when arriving from Event screen
  const [isFilmstripCollapsed, setIsFilmstripCollapsed] = useState<boolean>(
    Boolean(initialCapture)
  );

  const [reverseOrder, setReverseOrder] = useState<boolean>(
    initialCapture?.reverseViewOrder ?? event.reverseViewOrder
  );
  const [editorStep, setEditorStep] = useState<'trim' | 'focus' | 'crop'>('trim');
  const [loadingVideo, setLoadingVideo] = useState<boolean>(false);
  const [previewing, setPreviewing] = useState<boolean>(false);
  const [isPreviewOnDisplay, setIsPreviewOnDisplay] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [savingNotes, setSavingNotes] = useState<boolean>(false);

  // Ensure enforceOrder is active before applying signed saved focus values
  const [orderEnforced, setOrderEnforced] = useState<boolean>(false);
  const [pendingFocusSync, setPendingFocusSync] = useState<{ id: string; value: number } | null>(
    null
  );

  // Per-capture guest metadata & local follow-up notes
  const [blocksTitleAppend, setBlocksTitleAppend] = useState<string>(
    initialCapture?.blocksTitleAppend || ''
  );
  const [blocksDescription, setBlocksDescription] = useState<string>(
    initialCapture?.blocksDescription || ''
  );
  const [privateNotes, setPrivateNotes] = useState<string>(
    initialCapture?.privateNotes || ''
  );
  const [sendToBlocks, setSendToBlocks] = useState<boolean>(() =>
    Boolean(
      loggedIn &&
        event.autoUploadToBlocks !== false &&
        initialCapture?.blocksSyncStatus !== 'synced'
    )
  );

  const hydratedInitialIdRef = useRef<string | null>(null);
  const extractorRef = useRef<VideoFramesExtractorHandle | null>(null);
  const thumbUrlsRef = useRef<Record<string, string>>({});

  // Lock enforceOrder on mount so signed negative focus values are preserved accurately
  useEffect(() => {
    setEnforceOrder(true);
    setOrderEnforced(true);
  }, [setEnforceOrder]);

  // Apply queued saved focus once enforceOrder is active in useSequence's setFocus closure
  useEffect(() => {
    if (!orderEnforced || !pendingFocusSync) return;
    setFocus(pendingFocusSync.value);
    setPendingFocusSync(null);
  }, [orderEnforced, pendingFocusSync, setFocus]);

  // Load capture records only (zero image decoding until filmstrip is actually expanded)
  const loadCaptures = useCallback(async () => {
    await verifyDirectoryPermission(event.dirHandle, true);
    const items = await listCapturesForEvent(event.id);
    setAllCaptures(items);
  }, [event]);

  useEffect(() => {
    loadCaptures();
  }, [loadCaptures]);

  const visibleCaptures = useMemo(
    () => allCaptures.filter((c) => (showDiscarded ? true : c.status !== 'discarded')),
    [allCaptures, showDiscarded]
  );

  // Lazily load lightweight ~15 KB JPEG thumbnails ONLY when filmstrip is visible
  useEffect(() => {
    if (isFilmstripCollapsed || !event.dirHandle || visibleCaptures.length === 0) return;

    let cancelled = false;
    (async () => {
      const ok = await verifyDirectoryPermission(event.dirHandle, false);
      if (!ok || !event.dirHandle || cancelled) return;

      for (const item of visibleCaptures) {
        if (cancelled) return;
        if (thumbUrlsRef.current[item.id]) continue;

        const thumbFileName = getThumbFileName(item.quiltFileName);
        let thumbBlob: Blob | null = null;

        try {
          thumbBlob = await readFileFromEventDir(event.dirHandle, thumbFileName);
        } catch {
          // Backfill tiny thumbnail once from legacy Quilt PNG if available
          try {
            const quiltFile = await readFileFromEventDir(event.dirHandle, item.quiltFileName);
            if (cancelled) return;
            thumbBlob = await createThumbBlobFromQuiltFile(quiltFile, item.viewCount);
            writeBlobToEventDir(event.dirHandle, thumbFileName, thumbBlob).catch(() => {});
          } catch {
            // Draft capture without a Quilt yet — skip cleanly
          }
        }

        if (cancelled || !thumbBlob) continue;

        const objectUrl = URL.createObjectURL(thumbBlob);
        thumbUrlsRef.current[item.id] = objectUrl;
        setThumbnails({ ...thumbUrlsRef.current });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isFilmstripCollapsed, visibleCaptures, event.dirHandle]);

  // Revoke all thumbnail object URLs and reset sequence on unmount
  useEffect(() => {
    return () => {
      Object.values(thumbUrlsRef.current).forEach((u) => URL.revokeObjectURL(u));
      thumbUrlsRef.current = {};
      reset();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setIsPreviewOnDisplay(false);
  }, [focus, cropRegion, reverseOrder]);

  // Build thermal slip render options for any finalized capture on disk
  const getCaptureRenderOptions = useCallback(
    async (
      capture: EventCaptureRecord,
      titleAppendOverride?: string
    ): Promise<RenderReceiptOptions | null> => {
      if (!event.dirHandle) {
        toast.error('Event folder handle missing.');
        return null;
      }

      let quiltSource: HTMLImageElement | null = null;
      try {
        const file = await readFileFromEventDir(event.dirHandle, capture.quiltFileName);
        quiltSource = await loadImageFromBlob(file);
      } catch {
        toast.warn('Finalize this draft first to build its Quilt PNG before printing.');
        return null;
      }

      return {
        eventName: event.name,
        eventPageUrl: event.eventPageUrl,
        sequenceNumber: capture.sequenceNumber,
        blocksTitleAppend:
          titleAppendOverride !== undefined ? titleAppendOverride : capture.blocksTitleAppend,
        blocksPermalink: capture.blocksPermalink,
        quiltSource,
        viewCount: capture.viewCount,
        quiltCols: COLS,
        printerConfig: event.printerConfig,
      };
    },
    [event]
  );

  // Load the saved raw video file so Step 1 opens the live VideoFramesExtractor trim preview
  const openCaptureForEdit = useCallback(
    async (capture: EventCaptureRecord) => {
      if (!event.dirHandle) {
        toast.error('Event folder handle missing.');
        return;
      }

      // Clear previous frames without turning enforceOrder off
      setSourceFrames(undefined);
      setFrames(undefined);
      setRange(undefined);
      setEnforceOrder(true);

      setLoadingVideo(true);
      setActiveDisplayId(null);
      setIsPreviewOnDisplay(false);
      setSelectedCapture(capture);
      setReverseOrder(capture.reverseViewOrder);
      setBlocksTitleAppend(capture.blocksTitleAppend || '');
      setBlocksDescription(capture.blocksDescription || '');
      setPrivateNotes(capture.privateNotes || '');
      setSendToBlocks(
        Boolean(
          loggedIn &&
            event.autoUploadToBlocks !== false &&
            capture.blocksSyncStatus !== 'synced'
        )
      );
      setEditorStep('trim');
      setPendingFocusSync({ id: capture.id, value: capture.convergenceOffset || 0 });
      setCropRegion(capture.cropRegion || event.cropRegion);

      // Show "Processing hologram..." on the 16" display while loading editor, then release splash canvas
      const splash = buildStatusSplashQuilt('Processing hologram...', 'Adjusting timing & depth', {
        viewCount: capture.viewCount,
        aspectRatio: capture.aspectRatio,
        popPx: 26,
        accentColor: '#a855f7',
      });
      holoplayClient
        .showQuiltImage(splash, capture.viewCount, { silent: true })
        .finally(() => releaseCanvas(splash));

      try {
        const videoFile = await readFileFromEventDir(event.dirHandle, capture.rawVideoFileName);
        setRawVideoFile(videoFile);
      } catch (err) {
        console.error('Failed to load video for re-edit:', err);
        toast.error('Could not load saved raw video file from folder.');
      } finally {
        setLoadingVideo(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [event, loggedIn]
  );

  useEffect(() => {
    if (initialCapture && hydratedInitialIdRef.current !== initialCapture.id) {
      hydratedInitialIdRef.current = initialCapture.id;
      setIsFilmstripCollapsed(true);
      openCaptureForEdit(initialCapture);
    }
  }, [initialCapture, openCaptureForEdit]);

  const handleBack = async () => {
    try {
      await holoplayClient.clearDisplay({ silent: true });
    } catch {
      // Ignore Bridge offline errors
    }
    onBack();
  };

  const handleTogglePushSavedQuilt = async (capture: EventCaptureRecord) => {
    if (!event.dirHandle) return;

    if (activeDisplayId === capture.id) {
      await holoplayClient.clearDisplay({ silent: true });
      setActiveDisplayId(null);
      toast.info('Cleared 16" display');
      return;
    }

    let canvas: HTMLCanvasElement | null = null;
    try {
      const file = await readFileFromEventDir(event.dirHandle, capture.quiltFileName);
      canvas = await drawBlobToCanvas(file);
      await holoplayClient.showQuiltImage(canvas, capture.viewCount, { silent: true });
      setActiveDisplayId(capture.id);
      toast.success(`Showing #${String(capture.sequenceNumber).padStart(3, '0')} on 16" display`);
    } catch {
      toast.error('Finalize this draft first to build its Quilt PNG.');
    } finally {
      releaseCanvas(canvas);
    }
  };

  // 1-click upload for pending/failed captures directly from the filmstrip
  const handleQuickUploadCapture = async (capture: EventCaptureRecord) => {
    if (!event.dirHandle) {
      toast.error('Event folder handle missing.');
      return;
    }
    if (!loggedIn || !blocksClient) {
      toast.warn('Log in to Blocks first to upload.');
      return;
    }

    setUploadingCaptureId(capture.id);
    let quiltCanvas: HTMLCanvasElement | null = null;
    try {
      const quiltFile = await readFileFromEventDir(event.dirHandle, capture.quiltFileName);
      quiltCanvas = await drawBlobToCanvas(quiltFile);
      const jpegBlob = await canvasToBlob(quiltCanvas, 0.92);
      const jpegFile = new File(
        [jpegBlob],
        capture.quiltFileName.replace(/\.png$/i, '.jpg'),
        { type: 'image/jpeg' }
      );

      const { title, description } = buildBlocksMetadata(
        event.name,
        capture.sequenceNumber,
        capture,
        event.blocksTitlePrefix
      );

      const rows = Math.ceil(capture.viewCount / COLS);
      const created = await blocksClient.uploadAndCreateQuiltHologram(jpegFile, {
        isPublished: true,
        privacy: PrivacyType.Unlisted,
        title,
        description,
        aspectRatio: capture.aspectRatio,
        quiltCols: COLS,
        quiltRows: rows,
        quiltTileCount: capture.viewCount,
      });

      if (created?.id && event.blocksPlaylistId) {
        await addHologramToPlaylist(
          blocksClient,
          Number(event.blocksPlaylistId),
          Number(created.id)
        );
      }

      await patchCapture(capture.id, {
        blocksSyncStatus: 'synced',
        blocksHologramId: created?.id ? String(created.id) : undefined,
        blocksPermalink: created?.permalink,
        blocksError: undefined,
      });
      await syncGuestbookJsonToEventDir(event);
      await loadCaptures();
      toast.success(`Uploaded #${String(capture.sequenceNumber).padStart(3, '0')} to Blocks!`);
    } catch (err) {
      console.error('Quick Blocks upload failed:', err);
      await patchCapture(capture.id, {
        blocksSyncStatus: 'error',
        blocksError: err instanceof Error ? err.message : 'Blocks upload failed',
      });
      await loadCaptures();
      toast.error('Failed to upload capture to Blocks (finalize draft first if unsaved).');
    } finally {
      releaseCanvas(quiltCanvas);
      setUploadingCaptureId(null);
    }
  };

  // Hide a bad take from the UI and 16" loop while keeping the raw video & Quilt files on disk
  const handleToggleDiscard = async (capture: EventCaptureRecord) => {
    const isCurrentlyDiscarded = capture.status === 'discarded';
    const nextStatus = isCurrentlyDiscarded ? 'active' : 'discarded';

    await patchCapture(capture.id, { status: nextStatus });
    await syncGuestbookJsonToEventDir(event);

    if (!isCurrentlyDiscarded && selectedCapture?.id === capture.id) {
      setSelectedCapture(undefined);
      setRawVideoFile(null);
    }

    if (!isCurrentlyDiscarded && activeDisplayId === capture.id) {
      await holoplayClient.clearDisplay({ silent: true });
      setActiveDisplayId(null);
    }

    const seqLabel = String(capture.sequenceNumber).padStart(3, '0');
    if (isCurrentlyDiscarded) {
      toast.success(`Restored #${seqLabel} to event view`);
    } else {
      toast.info(`Hid #${seqLabel} from view (files kept on disk)`);
    }

    await loadCaptures();
  };

  // Called when VideoFramesExtractor green checkmark finishes extracting trimmed frames
  const handleTrimDone = () => {
    setIsPreviewOnDisplay(false);
    setEditorStep('focus');
  };

  // Helper to resolve the active frame list (only re-extract when on Trim step or no frames yet)
  const getWorkingFrames = async (): Promise<HTMLCanvasElement[] | null> => {
    if (editorStep !== 'trim' && frames && frames.length > 0) {
      return frames;
    }
    if (extractorRef.current) {
      const extracted = await extractorRef.current.ensureExtracted();
      if (extracted && extracted.length > 0) {
        return extracted;
      }
    }
    return frames && frames.length > 0 ? frames : null;
  };

  // Save only the 3 note/metadata fields locally without re-rendering or re-uploading
  const handleSaveNotesOnly = async () => {
    if (!selectedCapture) return;
    setSavingNotes(true);
    try {
      const trimmedTitleAppend = blocksTitleAppend.trim() || undefined;
      const trimmedDescription = blocksDescription.trim() || undefined;
      const trimmedPrivateNotes = privateNotes.trim() || undefined;

      const updated = await patchCapture(selectedCapture.id, {
        blocksTitleAppend: trimmedTitleAppend,
        blocksDescription: trimmedDescription,
        privateNotes: trimmedPrivateNotes,
      });
      if (updated) {
        setSelectedCapture(updated);
      }
      await syncGuestbookJsonToEventDir(event);
      await loadCaptures();
      toast.success(
        `Saved notes locally for #${String(selectedCapture.sequenceNumber).padStart(3, '0')}`
      );
    } finally {
      setSavingNotes(false);
    }
  };

  // Button 1: Toggle Preview on 16" display WITHOUT saving to disk or leaving the editor
  const handlePreviewOnDisplay = async () => {
    if (!selectedCapture) return;

    if (isPreviewOnDisplay) {
      await holoplayClient.clearDisplay({ silent: true });
      setIsPreviewOnDisplay(false);
      toast.info('Cleared preview from 16" display');
      return;
    }

    setPreviewing(true);
    let quiltCanvas: HTMLCanvasElement | null = null;
    try {
      const workingFrames = await getWorkingFrames();
      if (!workingFrames || workingFrames.length === 0) {
        toast.warn('Wait for video metadata to load before previewing.');
        return;
      }

      quiltCanvas = buildQuiltCanvas(workingFrames, {
        focus,
        cropRegion,
        reverseOrder: false,
        targetAspectRatio: event.aspectRatio,
      });

      await holoplayClient.showQuiltImage(quiltCanvas, workingFrames.length, { silent: false });
      setIsPreviewOnDisplay(true);
      toast.success('Previewing current edit on 16" display (not saved yet)');
    } catch (err) {
      console.error('Preview failed:', err);
      toast.error('Failed to build preview Quilt.');
    } finally {
      releaseCanvas(quiltCanvas);
      setPreviewing(false);
    }
  };

  // Button 2: Finalize, write PNG + tiny thumbnail to disk, persist trim/focus/crop/aspect, push to 16" display, optional auto-print & hand off to Spotlight
  const handleFinalizeAndDisplay = async () => {
    if (!selectedCapture || !event.dirHandle) return;
    setSaving(true);
    let quiltCanvas: HTMLCanvasElement | null = null;
    try {
      const workingFrames = await getWorkingFrames();
      if (!workingFrames || workingFrames.length === 0) {
        toast.warn('No frames extracted yet.');
        return;
      }

      const trimState = extractorRef.current?.getTrimState() ?? null;

      const effectiveAspect = getQuiltTileAspect(
        workingFrames[0],
        cropRegion,
        selectedCapture.aspectRatio || event.aspectRatio
      );

      quiltCanvas = buildQuiltCanvas(workingFrames, {
        focus,
        cropRegion,
        reverseOrder: false,
        targetAspectRatio: effectiveAspect,
      });

      const quiltBlob = await canvasToPngBlob(quiltCanvas);
      await writeBlobToEventDir(event.dirHandle, selectedCapture.quiltFileName, quiltBlob);

      // Write lightweight center-view JPEG thumbnail so filmstrip stays O(1) memory
      const midFrame = workingFrames[Math.floor(workingFrames.length / 2)];
      if (midFrame) {
        const thumbBlob = await createThumbBlobFromCanvas(midFrame);
        const thumbFileName = getThumbFileName(selectedCapture.quiltFileName);
        await writeBlobToEventDir(event.dirHandle, thumbFileName, thumbBlob);

        if (thumbUrlsRef.current[selectedCapture.id]) {
          URL.revokeObjectURL(thumbUrlsRef.current[selectedCapture.id]);
        }
        const nextThumbUrl = URL.createObjectURL(thumbBlob);
        thumbUrlsRef.current[selectedCapture.id] = nextThumbUrl;
        setThumbnails({ ...thumbUrlsRef.current });
      }

      // Push finalized Quilt immediately to the 16" display
      await holoplayClient.showQuiltImage(quiltCanvas, workingFrames.length, { silent: true });

      const trimmedTitleAppend = blocksTitleAppend.trim() || undefined;
      const trimmedDescription = blocksDescription.trim() || undefined;
      const trimmedPrivateNotes = privateNotes.trim() || undefined;

      const updated: Partial<EventCaptureRecord> = {
        status: 'active',
        convergenceOffset: focus,
        cropRegion,
        reverseViewOrder: reverseOrder,
        viewCount: workingFrames.length,
        aspectRatio: effectiveAspect,
        blocksTitleAppend: trimmedTitleAppend,
        blocksDescription: trimmedDescription,
        privateNotes: trimmedPrivateNotes,
      };

      // Persist exact in/out trim points so Re-Edit opens right back on these handles
      if (trimState && Number.isFinite(trimState.durationSec) && trimState.durationSec > 0) {
        updated.durationSec = trimState.durationSec;
        updated.trimStartSec = Math.max(0, trimState.startSec);
        updated.trimEndSec = Math.max(0, trimState.durationSec - trimState.endSec);
      }

      // Upload updated Quilt to Blocks only if Send to Blocks & Playlist is checked
      if (sendToBlocks) {
        if (!loggedIn || !blocksClient) {
          updated.blocksSyncStatus = 'error';
          updated.blocksError = 'Not logged in to Blocks when finalized';
        } else {
          try {
            const jpegBlob = await canvasToBlob(quiltCanvas, 0.92);
            const jpegFile = new File(
              [jpegBlob],
              selectedCapture.quiltFileName.replace(/\.png$/i, '.jpg'),
              { type: 'image/jpeg' }
            );
            const { title, description } = buildBlocksMetadata(
              event.name,
              selectedCapture.sequenceNumber,
              {
                blocksTitleAppend: trimmedTitleAppend,
                blocksDescription: trimmedDescription,
              },
              event.blocksTitlePrefix
            );
            const rows = Math.ceil(workingFrames.length / COLS);
            const created = await blocksClient.uploadAndCreateQuiltHologram(jpegFile, {
              isPublished: true,
              privacy: PrivacyType.Unlisted,
              title,
              description,
              aspectRatio: effectiveAspect,
              quiltCols: COLS,
              quiltRows: rows,
              quiltTileCount: workingFrames.length,
            });
            if (created?.id && event.blocksPlaylistId) {
              await addHologramToPlaylist(
                blocksClient,
                Number(event.blocksPlaylistId),
                Number(created.id)
              );
            }
            updated.blocksSyncStatus = 'synced';
            updated.blocksHologramId = created?.id ? String(created.id) : undefined;
            updated.blocksPermalink = created?.permalink;
            updated.blocksError = undefined;
          } catch (err) {
            updated.blocksSyncStatus = 'error';
            updated.blocksError = err instanceof Error ? err.message : 'Blocks upload failed';
          }
        }
      }

      const saved = await patchCapture(selectedCapture.id, updated);
      await syncGuestbookJsonToEventDir(event);

      const finalRecord = saved || { ...selectedCapture, ...updated };

      // Render thermal slip synchronously before finally releases quiltCanvas, then print in background
      if (event.printerConfig?.autoPrintOnSync && getPhomemoPrinterState().connected) {
        try {
          const slipCanvas = renderReceiptCanvas({
            eventName: event.name,
            eventPageUrl: event.eventPageUrl,
            sequenceNumber: finalRecord.sequenceNumber,
            blocksTitleAppend: finalRecord.blocksTitleAppend,
            blocksPermalink: finalRecord.blocksPermalink,
            quiltSource: quiltCanvas,
            viewCount: finalRecord.viewCount,
            quiltCols: COLS,
            printerConfig: event.printerConfig,
          });
          printCanvasToPhomemo(slipCanvas, {
            chunkDelayMs: event.printerConfig.bleChunkDelayMs ?? 20,
          })
            .then(() => {
              toast.success(`Auto-printed slip for #${finalRecord.sequenceNumber}!`);
            })
            .catch((printErr) => {
              console.error('Auto-print failed:', printErr);
              toast.warn(
                `Auto-print skipped: ${
                  printErr instanceof Error ? printErr.message : String(printErr)
                }`
              );
            })
            .finally(() => releaseCanvas(slipCanvas));
        } catch (printBuildErr) {
          console.error('Failed to build auto-print slip:', printBuildErr);
        }
      }

      toast.success(
        `Finalized #${String(selectedCapture.sequenceNumber).padStart(3, '0')} & pushed to 16" display!`
      );

      // Hand off to LiveBoothRunner spotlight hold
      if (onFinalized) {
        onFinalized(finalRecord);
      } else {
        onBack();
      }
    } catch (err) {
      console.error('Failed to finalize capture:', err);
      toast.error('Failed to finalize and save Quilt.');
    } finally {
      releaseCanvas(quiltCanvas);
      setSaving(false);
    }
  };

  const titlePreview = useMemo(() => {
    if (!selectedCapture) return '';
    return buildBlocksMetadata(
      event.name,
      selectedCapture.sequenceNumber,
      {
        blocksTitleAppend,
        blocksDescription,
      },
      event.blocksTitlePrefix
    ).title;
  }, [selectedCapture, event.name, event.blocksTitlePrefix, blocksTitleAppend, blocksDescription]);

  const discardedCount = allCaptures.filter((c) => c.status === 'discarded').length;

  return (
    <div className="w-full max-w-5xl flex flex-col gap-2.5 pb-6">
      {/* Combined Header + Filmstrip Toggle Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-base-200/80 px-3 py-2 rounded-xl border border-base-300">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <h2 className="m-0 text-base font-bold truncate">
            Review &amp; Re-Edit — {event.name}
          </h2>
          {selectedCapture && (
            <span
              title={`Blocks Title: ${titlePreview}`}
              className="badge badge-primary badge-sm font-mono font-semibold"
            >
              #{String(selectedCapture.sequenceNumber).padStart(3, '0')}
            </span>
          )}
          {selectedCapture?.blocksSyncStatus === 'synced' && (
            <span className="badge badge-success badge-xs">Synced to Blocks</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <PrinterConnectButton />

          {discardedCount > 0 && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => {
                if (isFilmstripCollapsed) {
                  setIsFilmstripCollapsed(false);
                  setShowDiscarded(true);
                } else {
                  setShowDiscarded((s) => !s);
                }
              }}
            >
              {!isFilmstripCollapsed && showDiscarded
                ? 'Hide Hidden'
                : `Hidden (${discardedCount})`}
            </button>
          )}

          {allCaptures.length > 0 && (
            <button
              type="button"
              className="btn btn-xs btn-outline"
              onClick={() => setIsFilmstripCollapsed((c) => !c)}
            >
              {isFilmstripCollapsed
                ? `Captures (${visibleCaptures.length}) ▼`
                : 'Hide Thumbnails ▲'}
            </button>
          )}

          <button type="button" className="btn btn-xs btn-ghost" onClick={handleBack}>
            ← Back
          </button>
        </div>
      </div>

      {/* Expandable Capture Filmstrip Grid */}
      {allCaptures.length > 0 && !isFilmstripCollapsed && (
        <div className="bg-base-200/70 rounded-xl border border-base-300 p-3 grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3">
          {visibleCaptures.map((cap) => {
            const isSelected = selectedCapture?.id === cap.id;
            const isOnDisplay = activeDisplayId === cap.id;
            const isDiscarded = cap.status === 'discarded';
            const isUploading = uploadingCaptureId === cap.id;
            const syncErrorDetail =
              cap.blocksError ||
              (cap.blocksSyncStatus === 'error'
                ? 'Not logged in to Blocks when captured (or upload failed)'
                : undefined);

            return (
              <div
                key={cap.id}
                className={cls(
                  'relative rounded-lg border p-2 flex flex-col gap-1.5 bg-base-100 transition-all',
                  isSelected ? 'border-primary ring-2 ring-primary/40' : 'border-base-300',
                  isDiscarded && 'opacity-50'
                )}
              >
                <button
                  type="button"
                  title={isDiscarded ? 'Restore capture' : 'Hide from event view'}
                  className="btn btn-circle btn-xs btn-ghost absolute top-1 right-1 z-10 bg-base-100/80"
                  onClick={() => handleToggleDiscard(cap)}
                >
                  {isDiscarded ? '↺' : '✕'}
                </button>

                <div
                  className="aspect-video bg-black rounded overflow-hidden cursor-pointer"
                  onClick={() => openCaptureForEdit(cap)}
                >
                  {thumbnails[cap.id] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={thumbnails[cap.id]}
                      alt={`Capture #${cap.sequenceNumber}`}
                      className="m-0 block w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[10px] opacity-60">
                      #{String(cap.sequenceNumber).padStart(3, '0')}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>#{String(cap.sequenceNumber).padStart(3, '0')}</span>
                  <span
                    title={syncErrorDetail}
                    className={cls('badge badge-xs', {
                      'badge-error': cap.blocksSyncStatus === 'error',
                      'badge-success': cap.blocksSyncStatus === 'synced',
                      'badge-warning': cap.status === 'pending',
                    })}
                  >
                    {cap.status === 'pending' ? 'draft' : cap.blocksSyncStatus}
                  </span>
                </div>

                {(cap.blocksTitleAppend || cap.privateNotes) && (
                  <p className="m-0 text-[11px] opacity-75 truncate">
                    {cap.blocksTitleAppend || `🔒 ${cap.privateNotes}`}
                  </p>
                )}

                {syncErrorDetail && (
                  <p className="m-0 text-[11px] text-error leading-tight">{syncErrorDetail}</p>
                )}

                <div className="flex gap-1">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary flex-1"
                    onClick={() => openCaptureForEdit(cap)}
                  >
                    Re-edit
                  </button>
                  {cap.blocksSyncStatus !== 'synced' && (
                    <button
                      type="button"
                      className={cls('btn btn-xs btn-accent btn-outline', {
                        loading: isUploading,
                      })}
                      disabled={isUploading}
                      title="Upload to Blocks & Playlist now"
                      onClick={() => handleQuickUploadCapture(cap)}
                    >
                      ☁
                    </button>
                  )}
                  <button
                    type="button"
                    className={cls('btn btn-xs btn-info', { 'btn-outline': !isOnDisplay })}
                    title={isOnDisplay ? 'Remove from 16" display' : 'Show on 16" display'}
                    onClick={() => handleTogglePushSavedQuilt(cap)}
                  >
                    {isOnDisplay ? '16" ×' : '16"'}
                  </button>
                </div>

                {/* Per-capture Thermal Reprint Row */}
                {cap.status !== 'pending' && (
                  <PrintSlipButton
                    getRenderOptions={() => getCaptureRenderOptions(cap)}
                    printerConfig={event.printerConfig}
                    label="🖨️ Print"
                    compact
                    showImageOnlyButton
                    className="w-full justify-between"
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Active Editor Workspace */}
      {selectedCapture && (
        <div className="p-3 bg-base-200/70 rounded-xl border border-base-300 flex flex-col gap-2.5">
          {/* Compact Single-Row Metadata & Notes Strip */}
          <div className="bg-base-100/90 px-2.5 py-2 rounded-lg border border-base-300 grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
            <label className="form-control md:col-span-3" title={`Full title: ${titlePreview}`}>
              <span className="text-[11px] font-semibold leading-tight mb-0.5 truncate">
                Title Append <span className="opacity-55 font-normal">(Public)</span>
              </span>
              <input
                type="text"
                className="input input-bordered input-xs h-8 w-full"
                placeholder="e.g. Jeff & Sarah"
                value={blocksTitleAppend}
                onChange={(e) => setBlocksTitleAppend(e.target.value)}
              />
            </label>

            <label className="form-control md:col-span-4">
              <span className="text-[11px] font-semibold leading-tight mb-0.5 truncate">
                Blocks Description <span className="opacity-55 font-normal">(Public)</span>
              </span>
              <input
                type="text"
                className="input input-bordered input-xs h-8 w-full"
                placeholder={`Captured at ${event.name}`}
                value={blocksDescription}
                onChange={(e) => setBlocksDescription(e.target.value)}
              />
            </label>

            <label className="form-control md:col-span-3">
              <span className="text-[11px] font-semibold leading-tight mb-0.5 truncate">
                Private Notes <span className="text-warning font-normal">(Local)</span>
              </span>
              <input
                type="text"
                className="input input-bordered input-xs h-8 w-full"
                placeholder="e.g. jeff@gmail.com"
                value={privateNotes}
                onChange={(e) => setPrivateNotes(e.target.value)}
              />
            </label>

            <div className="md:col-span-2 flex justify-end">
              <button
                type="button"
                title={
                  selectedCapture.blocksSyncStatus === 'synced'
                    ? 'Save notes locally without re-uploading to Blocks'
                    : 'Save notes locally'
                }
                className={cls('btn btn-xs btn-outline h-8 w-full whitespace-nowrap', {
                  loading: savingNotes,
                })}
                disabled={savingNotes || saving}
                onClick={handleSaveNotesOnly}
              >
                Save Notes
              </button>
            </div>
          </div>

          {/* Step Switcher + Reverse View Order (Trim step only, applied on Extract) */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-base-300 pb-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className={cls('btn btn-xs', editorStep === 'trim' ? 'btn-primary' : 'btn-ghost')}
                onClick={() => setEditorStep('trim')}
              >
                1. Trim
              </button>
              <button
                type="button"
                className={cls('btn btn-xs', editorStep === 'focus' ? 'btn-primary' : 'btn-ghost')}
                disabled={!frames?.length}
                onClick={() => setEditorStep('focus')}
              >
                2. Focus / Parallax
              </button>
              <button
                type="button"
                className={cls('btn btn-xs', editorStep === 'crop' ? 'btn-primary' : 'btn-ghost')}
                disabled={!frames?.length}
                onClick={() => setEditorStep('crop')}
              >
                3. Crop
              </button>
            </div>

            {editorStep === 'trim' && (
              <label
                className="cursor-pointer flex items-center gap-2 text-xs font-medium"
                title="Applied when extracting frames in Step 1"
              >
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs checkbox-primary"
                  checked={reverseOrder}
                  onChange={(e) => setReverseOrder(e.target.checked)}
                />
                <span>Reverse View Order (on Extract)</span>
              </label>
            )}
          </div>

          {loadingVideo ? (
            <div className="py-10 flex justify-center">
              <span className="loading loading-spinner loading-lg" />
            </div>
          ) : (
            <>
              <VideoFramesExtractor
                extractorRef={extractorRef}
                activated={editorStep === 'trim'}
                initialFile={rawVideoFile}
                fallbackDurationSec={selectedCapture.durationSec}
                initialTrimStartSec={selectedCapture.trimStartSec}
                initialTrimEndSec={selectedCapture.trimEndSec}
                hideFileInput
                reverseOrder={reverseOrder}
                onDone={handleTrimDone}
              />
              <LightFieldFocusEditor
                activated={editorStep === 'focus'}
                commitOnChange
                onDone={() => setEditorStep('crop')}
              />
              <LightFieldCropEditor
                activated={editorStep === 'crop'}
                hideConfirmButton
                captureKey={selectedCapture.id}
                initialAspectRatio={selectedCapture.aspectRatio}
                onDone={handleFinalizeAndDisplay}
              />

              {/* Persistent Bottom Action Bar across all 3 steps */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-base-300">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs opacity-75">
                    Editing <strong>#{String(selectedCapture.sequenceNumber).padStart(3, '0')}</strong>
                  </span>
                  {selectedCapture.status !== 'pending' && (
                    <PrintSlipButton
                      getRenderOptions={() =>
                        getCaptureRenderOptions(
                          selectedCapture,
                          blocksTitleAppend.trim() || selectedCapture.blocksTitleAppend
                        )
                      }
                      printerConfig={event.printerConfig}
                      label="🖨️ Reprint"
                      compact
                      showImageOnlyButton
                    />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label className="cursor-pointer flex items-center gap-2 text-xs font-semibold">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-xs checkbox-info"
                      checked={sendToBlocks}
                      disabled={!loggedIn}
                      onChange={(e) => setSendToBlocks(e.target.checked)}
                    />
                    <span>Send to Blocks &amp; Playlist</span>
                  </label>

                  <button
                    type="button"
                    className={cls('btn btn-sm btn-info', {
                      'btn-outline': !isPreviewOnDisplay,
                      loading: previewing,
                    })}
                    disabled={previewing || saving || !rawVideoFile}
                    onClick={handlePreviewOnDisplay}
                  >
                    {isPreviewOnDisplay ? '👁 Stop preview' : '👁 Preview on display'}
                  </button>

                  <button
                    type="button"
                    className={cls('btn btn-sm btn-success font-bold', { loading: saving })}
                    disabled={saving || previewing || !rawVideoFile}
                    onClick={handleFinalizeAndDisplay}
                  >
                    ✓ Finalize and Display Now
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};