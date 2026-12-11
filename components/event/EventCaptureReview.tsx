import { PrivacyType } from '@lookingglass/blocks.js';
import cls from 'classnames';
import React, { FC, useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';

import useBlocksAPI from '@/components/blocks/useBlocksAPI';
import { useSequence } from '@/components/editor/useSequence';
import { LightFieldCropEditor } from '@/components/processors/LightFieldCropEditor';
import { LightFieldFocusEditor } from '@/components/processors/LightFieldFocusEditor';
import { VideoFramesExtractor } from '@/components/processors/VideoFramesExtractor';
import { canvasToBlob, drawBlobToCanvas } from '@/utils/canvas';
import { COLS } from '@/utils/constant';
import {
  EventCaptureRecord,
  EventConfig,
  listCapturesForEvent,
  patchCapture,
  readFileFromEventDir,
  verifyDirectoryPermission,
  writeBlobToEventDir,
} from '@/utils/eventDb';
import { holoplayClient } from '@/utils/holoplay';
import {
  buildQuiltCanvas,
  buildStatusSplashQuilt,
  canvasToPngBlob,
} from '@/utils/quiltBuilder';

export interface EventCaptureReviewProps {
  event: EventConfig;
  initialCapture?: EventCaptureRecord;
  onBack: () => void;
}

export const EventCaptureReview: FC<EventCaptureReviewProps> = ({
  event,
  initialCapture,
  onBack,
}) => {
  const { blocksClient, loggedIn } = useBlocksAPI();
  const {
    frames,
    setFrames,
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

  const [reverseOrder, setReverseOrder] = useState<boolean>(
    initialCapture?.reverseViewOrder ?? event.reverseViewOrder
  );
  const [editorStep, setEditorStep] = useState<'trim' | 'focus' | 'crop'>('trim');
  const [loadingVideo, setLoadingVideo] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);

  const loadCaptures = useCallback(async () => {
    const ok = await verifyDirectoryPermission(event.dirHandle, true);
    const items = await listCapturesForEvent(event.id);
    setAllCaptures(items);

    if (ok && event.dirHandle) {
      const thumbs: Record<string, string> = {};
      for (const item of items) {
        try {
          const file = await readFileFromEventDir(event.dirHandle, item.quiltFileName);
          thumbs[item.id] = URL.createObjectURL(file);
        } catch {
          // Skip missing file
        }
      }
      setThumbnails(thumbs);
    }
  }, [event]);

  useEffect(() => {
    loadCaptures();
    return () => {
      reset();
    };
  }, [loadCaptures]);

  // Load the saved raw video file so Step 1 opens the live VideoFramesExtractor trim preview
  const openCaptureForEdit = useCallback(
    async (capture: EventCaptureRecord) => {
      if (!event.dirHandle) {
        toast.error('Event folder handle missing.');
        return;
      }

      setLoadingVideo(true);
      setSelectedCapture(capture);
      setReverseOrder(capture.reverseViewOrder);
      setEditorStep('trim');
      setEnforceOrder(true);
      setFocus(capture.convergenceOffset || 0);
      setCropRegion(event.cropRegion);

      // Show "Processing hologram..." on the 16" display while re-editing
      const splash = buildStatusSplashQuilt('Processing hologram...', 'Adjusting timing & depth', {
        viewCount: capture.viewCount,
        aspectRatio: capture.aspectRatio,
        popPx: 26,
        accentColor: '#a855f7',
      });
      holoplayClient.showQuiltImage(splash, capture.viewCount, { silent: true });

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
    [event, setEnforceOrder, setFocus, setCropRegion]
  );

  useEffect(() => {
    if (initialCapture) {
      openCaptureForEdit(initialCapture);
    }
  }, [initialCapture, openCaptureForEdit]);

  // Hide a bad take from the UI and 16" loop while keeping the raw video & Quilt files on disk
  const handleToggleDiscard = async (capture: EventCaptureRecord) => {
    const isCurrentlyDiscarded = capture.status === 'discarded';
    const nextStatus = isCurrentlyDiscarded ? 'active' : 'discarded';

    await patchCapture(capture.id, { status: nextStatus });

    if (!isCurrentlyDiscarded && selectedCapture?.id === capture.id) {
      setSelectedCapture(undefined);
      setRawVideoFile(null);
    }

    const seqLabel = String(capture.sequenceNumber).padStart(3, '0');
    if (isCurrentlyDiscarded) {
      toast.success(`Restored #${seqLabel} to event view`);
    } else {
      toast.info(`Hid #${seqLabel} from view (files kept on disk)`);
    }

    await loadCaptures();
  };

  // Called when VideoFramesExtractor finishes extracting trimmed frames
  const handleTrimDone = () => {
    if (reverseOrder && frames?.length) {
      setFrames([...frames].reverse());
    }
    setEditorStep('focus');
  };

  const handleSaveAndRepush = async () => {
    if (!selectedCapture || !frames?.length || !event.dirHandle) return;
    setSaving(true);

    try {
      const quiltCanvas = buildQuiltCanvas(frames, {
        focus,
        cropRegion,
        reverseOrder: false, // Already applied on trim / toggle
        targetAspectRatio: selectedCapture.aspectRatio,
      });

      const pngBlob = await canvasToPngBlob(quiltCanvas);
      await writeBlobToEventDir(event.dirHandle, selectedCapture.quiltFileName, pngBlob);

      const updated = await patchCapture(selectedCapture.id, {
        convergenceOffset: focus,
        reverseViewOrder: reverseOrder,
        blocksSyncStatus: loggedIn ? 'syncing' : selectedCapture.blocksSyncStatus,
      });

      // Push immediately to 16" Looking Glass
      await holoplayClient.showQuiltImage(quiltCanvas, frames.length, { silent: true });

      // Refresh thumbnail
      setThumbnails((prev) => ({
        ...prev,
        [selectedCapture.id]: URL.createObjectURL(pngBlob),
      }));

      // Re-upload updated Quilt to Blocks if logged in
      if (loggedIn && blocksClient && updated) {
        const jpegBlob = await canvasToBlob(quiltCanvas, 0.92);
        const file = new File([jpegBlob], selectedCapture.quiltFileName.replace(/\.png$/, '.jpg'), {
          type: 'image/jpeg',
        });
        const rows = Math.ceil(frames.length / COLS);
        const seqLabel = String(selectedCapture.sequenceNumber).padStart(3, '0');
        const hologram = await blocksClient.uploadAndCreateQuiltHologram(file, {
          isPublished: true,
          privacy: PrivacyType.Unlisted,
          title: `${event.name} #${seqLabel} (Edited)`,
          description: `Edited hologram from ${event.name}`,
          aspectRatio: selectedCapture.aspectRatio,
          quiltCols: COLS,
          quiltRows: rows,
          quiltTileCount: frames.length,
        });
        await patchCapture(selectedCapture.id, {
          blocksSyncStatus: 'synced',
          blocksHologramId: hologram?.id,
          blocksPermalink: hologram?.permalink,
        });
      }

      toast.success(
        `Saved & pushed Capture #${String(selectedCapture.sequenceNumber).padStart(3, '0')} to 16" display`
      );
      await loadCaptures();
    } catch (err) {
      console.error('Re-edit save failed:', err);
      toast.error('Failed to save edited Quilt.');
    } finally {
      setSaving(false);
    }
  };

  const handleQuickPushSavedQuilt = async (capture: EventCaptureRecord) => {
    if (!event.dirHandle) return;
    try {
      const file = await readFileFromEventDir(event.dirHandle, capture.quiltFileName);
      const canvas = await drawBlobToCanvas(file);
      await holoplayClient.showQuiltImage(canvas, capture.viewCount, { silent: true });
      toast.success(`Showing #${String(capture.sequenceNumber).padStart(3, '0')} on 16" display`);
    } catch {
      toast.error('Could not read Quilt PNG from folder.');
    }
  };

  const discardedCount = allCaptures.filter((c) => c.status === 'discarded').length;
  const visibleCaptures = showDiscarded
    ? allCaptures
    : allCaptures.filter((c) => c.status === 'active');

  return (
    <div className="w-full max-w-5xl flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0">Review &amp; Re-Edit — {event.name}</h2>
          <p className="m-0 text-xs opacity-75">
            Select any capture to trim start/end, adjust focus, or crop and re-push to the 16&quot; display.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {discardedCount > 0 && (
            <button
              type="button"
              className="btn btn-xs btn-ghost border border-base-300"
              onClick={() => setShowDiscarded(!showDiscarded)}
            >
              {showDiscarded ? 'Hide Deleted' : `Show Hidden (${discardedCount})`}
            </button>
          )}
          <button type="button" className="btn btn-sm btn-ghost" onClick={onBack}>
            ← Back
          </button>
        </div>
      </div>

      {/* Capture Filmstrip (All Captures in Event) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
        {visibleCaptures.map((cap) => {
          const isSelected = selectedCapture?.id === cap.id;
          const isDiscarded = cap.status === 'discarded';
          return (
            <div
              key={cap.id}
              className={cls(
                'card bg-base-200 border p-2 flex flex-col gap-2 relative',
                isSelected ? 'border-primary ring-2 ring-primary/40' : 'border-base-300',
                isDiscarded && 'opacity-50'
              )}
            >
              {/* Quick Hide / Restore Button */}
              <button
                type="button"
                className={cls(
                  'btn btn-circle btn-xs absolute top-3 right-3 z-10 shadow',
                  isDiscarded
                    ? 'btn-warning'
                    : 'bg-black/75 hover:bg-error text-white border-none'
                )}
                onClick={() => handleToggleDiscard(cap)}
                title={
                  isDiscarded
                    ? 'Restore capture to active view'
                    : 'Hide bad take from view & 16" loop (keeps files on disk)'
                }
              >
                {isDiscarded ? '↩' : '✕'}
              </button>

              <div className="aspect-video bg-black rounded overflow-hidden">
                {thumbnails[cap.id] && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={thumbnails[cap.id]}
                    alt={cap.quiltFileName}
                    className="w-full h-full object-cover"
                  />
                )}
              </div>
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>
                  #{String(cap.sequenceNumber).padStart(3, '0')}
                  {isDiscarded && <span className="text-error ml-1">(Hidden)</span>}
                </span>
                <span className="badge badge-xs">{cap.blocksSyncStatus}</span>
              </div>
              <div className="flex gap-1">
                <button
                  type="button"
                  className="btn btn-xs btn-primary flex-1"
                  onClick={() => openCaptureForEdit(cap)}
                >
                  Re-edit
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-info btn-outline"
                  onClick={() => handleQuickPushSavedQuilt(cap)}
                >
                  16&quot;
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Full 3-Step /video Capture Pipeline: 1. Trim -> 2. Focus -> 3. Crop */}
      {selectedCapture && (
        <div className="p-5 rounded-xl bg-base-200/80 border border-base-300 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-base-300 pb-3">
            <h3 className="m-0">
              Editing Capture #{String(selectedCapture.sequenceNumber).padStart(3, '0')}
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={cls('btn btn-xs', editorStep === 'trim' ? 'btn-primary' : 'btn-ghost')}
                onClick={() => setEditorStep('trim')}
              >
                1. Trim Start &amp; End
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
                3. Crop Box
              </button>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                onClick={() => {
                  const nextRev = !reverseOrder;
                  setReverseOrder(nextRev);
                  if (frames?.length) setFrames([...frames].reverse());
                }}
              >
                Flip View Order ({reverseOrder ? 'Reversed' : 'Normal'})
              </button>
            </div>
          </div>

          {loadingVideo ? (
            <div className="py-10 flex justify-center">
              <span className="loading loading-spinner loading-lg" />
            </div>
          ) : (
            <>
              <VideoFramesExtractor
                activated={editorStep === 'trim'}
                initialFile={rawVideoFile}
                hideFileInput
                onDone={handleTrimDone}
              />
              <LightFieldFocusEditor
                activated={editorStep === 'focus'}
                onDone={() => setEditorStep('crop')}
              />
              <LightFieldCropEditor
                activated={editorStep === 'crop'}
                onDone={handleSaveAndRepush}
              />

              {editorStep !== 'trim' && (
                <div className="flex justify-end gap-2 pt-2 border-t border-base-300">
                  <button
                    type="button"
                    className={cls('btn btn-success', { loading: saving })}
                    disabled={saving || !frames?.length}
                    onClick={handleSaveAndRepush}
                  >
                    Overwrite Quilt &amp; Push to 16&quot; Display
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};