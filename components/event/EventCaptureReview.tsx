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
  const [activeDisplayId, setActiveDisplayId] = useState<string | null>(null);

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
      setActiveDisplayId(null);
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
      setActiveDisplayId(selectedCapture.id);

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