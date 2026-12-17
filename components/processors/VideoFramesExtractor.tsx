import styled from '@emotion/styled';
import { Slider } from '@mui/material';
import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';

import { IconButton } from '@/components/common/IconButton';
import { useProgress } from '@/components/editor/useProgress';
import { useSequence } from '@/components/editor/useSequence';
import { drawSourceToCanvas } from '@/utils/canvas';
import { COLS } from '@/utils/constant';

import { useSource } from '../editor/useSource';

const NoFrames: HTMLCanvasElement[] = [];
const maxFrameWidth = 1000;
const ASSUMED_FPS = 30;
const FRAME_STEP = 1 / ASSUMED_FPS;

const StyledSlider = styled(Slider)<{ showcenter: string }>`
  .MuiSlider-rail {
    height: 0.6rem;
    background-color: rgba(100, 116, 139, 0.3);
    opacity: 1;
  }

  .MuiSlider-track {
    height: 0.6rem;
    border-radius: 4px;
    border: none;
    background-color: #3b82f6;
  }

  .MuiSlider-thumb {
    width: 20px;
    height: 28px;
    border-radius: 4px;
    border: 2px solid #ffffff;
    background-color: #3b82f6;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);

    &:hover,
    &.Mui-active {
      box-shadow: 0 0 0 8px rgba(59, 130, 246, 0.2);
    }

    ${(props) =>
      props.showcenter === 'true' &&
      `
      &[data-index="1"] {
        background-color: #f59e0b;
        border-color: #ffffff;
        width: 22px;
        height: 32px;
        z-index: 2;

        &:hover,
        &.Mui-active {
          box-shadow: 0 0 0 8px rgba(245, 158, 11, 0.25);
        }
      }
    `}
  }

  .MuiSlider-valueLabel {
    background-color: #1e293b;
    font-size: 0.75rem;
    border-radius: 4px;
    padding: 2px 6px;
  }
`;

export interface VideoFramesExtractorTrimState {
  startSec: number;
  centerSec: number;
  endSec: number;
  durationSec: number;
}

export interface VideoFramesExtractorHandle {
  ensureExtracted: () => Promise<HTMLCanvasElement[] | null>;
  getTrimState: () => VideoFramesExtractorTrimState | null;
}

export interface VideoFramesExtractorProps {
  activated?: boolean;
  onDone: () => void;
  initialFile?: File | null;
  fallbackDurationSec?: number;
  initialTrimStartSec?: number;
  initialTrimEndSec?: number;
  hideFileInput?: boolean;
  reverseOrder?: boolean;
  extractorRef?: React.Ref<VideoFramesExtractorHandle>;
}

const buildTrimSignature = (
  range: [number, number, number],
  centerMode: boolean,
  blinks: number[],
  reversed: boolean
) =>
  `${range[0].toFixed(4)}|${range[1].toFixed(4)}|${range[2].toFixed(4)}|${centerMode}|${blinks
    .map((b) => b.toFixed(3))
    .join(',')}|${reversed}`;

const computeInitialRange = (
  videoDuration: number,
  trimStartOffset?: number,
  trimEndOffset?: number
): [number, number, number] => {
  const safeDur = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : 8.0;
  const rawStart =
    typeof trimStartOffset === 'number' && Number.isFinite(trimStartOffset) && trimStartOffset > 0
      ? trimStartOffset
      : 0;
  const rawEndOffset =
    typeof trimEndOffset === 'number' && Number.isFinite(trimEndOffset) && trimEndOffset > 0
      ? trimEndOffset
      : 0;

  let start = Math.max(0, Math.min(rawStart, Math.max(0, safeDur - 0.1)));
  let end = Math.max(0.1, Math.min(safeDur, safeDur - rawEndOffset));

  if (end - start < 0.1) {
    start = 0;
    end = safeDur;
  }

  const mid = (start + end) / 2;
  return [start, mid, end];
};

const getFiniteVideoDuration = (video: HTMLVideoElement): number | null => {
  if (Number.isFinite(video.duration) && video.duration > 0 && video.duration < 10000) {
    return video.duration;
  }
  if (video.seekable && video.seekable.length > 0) {
    const end = video.seekable.end(video.seekable.length - 1);
    if (Number.isFinite(end) && end > 0 && end < 10000) {
      return end;
    }
  }
  if (Number.isFinite(video.currentTime) && video.currentTime > 0 && video.currentTime < 10000) {
    return video.currentTime;
  }
  return null;
};

const resolveVideoDuration = (
  video: HTMLVideoElement,
  fallbackSec?: number
): Promise<number> => {
  const immediate = getFiniteVideoDuration(video);
  if (immediate) {
    return Promise.resolve(immediate);
  }

  return new Promise<number>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('durationchange', onDurationReady);
      video.removeEventListener('timeupdate', onDurationReady);
      video.removeEventListener('seeked', onSeeked);
      const found = getFiniteVideoDuration(video);
      const safeFallback =
        fallbackSec && Number.isFinite(fallbackSec) && fallbackSec > 0 ? fallbackSec : 8.0;
      resolve(found ?? safeFallback);
    };

    const onDurationReady = () => {
      if (getFiniteVideoDuration(video)) {
        finish();
      }
    };

    const onSeeked = () => finish();

    video.addEventListener('durationchange', onDurationReady);
    video.addEventListener('timeupdate', onDurationReady);
    video.addEventListener('seeked', onSeeked);

    try {
      video.currentTime = 999999;
    } catch {
      finish();
    }

    window.setTimeout(finish, 2000);
  });
};

const VideoFramesExtractorComponent = ({
  activated,
  onDone,
  initialFile,
  fallbackDurationSec,
  initialTrimStartSec,
  initialTrimEndSec,
  hideFileInput = false,
  reverseOrder = false,
  extractorRef,
}: VideoFramesExtractorProps): JSX.Element | null => {
  const { updateProgress } = useProgress();
  const { frames: sequenceFrames, sourceFrames, setSourceFrames, setFrames } = useSequence();
  const { setSourceInfo } = useSource();

  const inputRef = useRef<HTMLInputElement>(null);
  const sliderContainerRef = useRef<HTMLDivElement>(null);
  const isDraggingThumbRef = useRef<boolean>(false);
  const userTouchedTrimRef = useRef<boolean>(false);
  const [files, setFiles] = useState<FileList | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoFrames, setVideoFrames] = useState<HTMLCanvasElement[]>(NoFrames);

  const [processing, setProcessing] = useState(false);
  const processingRef = useRef<boolean>(false);
  const [isLoaded, setIsLoaded] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [duration, setDuration] = useState(0);

  const durationRef = useRef<number>(0);
  durationRef.current = duration;

  const [isExpanded, setIsExpanded] = useState(false);
  const [showCenterControl, setShowCenterControl] = useState(false);
  const [showImbalanceWarning, setShowImbalanceWarning] = useState(false);
  const [blinkTimes, setBlinkTimes] = useState<number[]>([]);

  const [timeRange, setTimeRange] = useState<[number, number, number]>([0, 0, 0]);
  const [currentTime, setCurrentTime] = useState(0);

  const timeRangeRef = useRef<[number, number, number]>([0, 0, 0]);
  timeRangeRef.current = timeRange;

  const expectedNumberOfFrames = useRef(0);
  const frameIndexRef = useRef(0);
  const frameWidth = useRef(0);
  const frameHeight = useRef(0);

  const lastExtractedSigRef = useRef<string>('');
  const advanceAfterExtractRef = useRef<boolean>(true);
  const pendingExtractResolversRef = useRef<Array<(frames: HTMLCanvasElement[] | null) => void>>([]);
  const captureStepRef = useRef<() => void>(() => {});

  const createFrame = () => {
    return drawSourceToCanvas(videoRef.current!, frameWidth.current, frameHeight.current);
  };

  useEffect(() => {
    const clearThumbDrag = () => {
      isDraggingThumbRef.current = false;
    };
    window.addEventListener('pointerup', clearThumbDrag);
    window.addEventListener('pointercancel', clearThumbDrag);
    return () => {
      window.removeEventListener('pointerup', clearThumbDrag);
      window.removeEventListener('pointercancel', clearThumbDrag);
    };
  }, []);

  // Revoke video object URL on unmount so large raw WebM blobs never leak
  useEffect(() => {
    const videoEl = videoRef.current;
    return () => {
      if (videoEl?.src && videoEl.src.startsWith('blob:')) {
        URL.revokeObjectURL(videoEl.src);
        videoEl.src = '';
      }
    };
  }, []);

  useEffect(() => {
    if (!initialFile && activated && (!sourceFrames || sourceFrames.length === 0)) {
      processingRef.current = false;
      userTouchedTrimRef.current = false;
      setIsLoaded(false);
      setProcessing(false);
      setIsPlaying(false);
      setIsExpanded(false);
      setShowImbalanceWarning(false);
      setFiles(null);
      setBlinkTimes([]);
      setTimeRange([0, 0, 0]);
      timeRangeRef.current = [0, 0, 0];
      lastExtractedSigRef.current = '';
      if (inputRef.current) {
        inputRef.current.value = '';
      }
      if (videoRef.current?.src) {
        URL.revokeObjectURL(videoRef.current.src);
        videoRef.current.src = '';
      }
    }
  }, [activated, sourceFrames, initialFile]);

  const onVideoMetadataLoaded = async () => {
    const video = videoRef.current;
    if (!video) return;

    const videoDuration = await resolveVideoDuration(video, fallbackDurationSec);
    if (!videoRef.current) return;

    setDuration(videoDuration);
    durationRef.current = videoDuration;

    const initialRange = computeInitialRange(
      videoDuration,
      initialTrimStartSec,
      initialTrimEndSec
    );
    setTimeRange(initialRange);
    timeRangeRef.current = initialRange;
    setCurrentTime(initialRange[1]);
    setIsLoaded(true);

    const { videoWidth, videoHeight } = videoRef.current;
    frameWidth.current = Math.floor(Math.min(videoWidth, maxFrameWidth));
    frameHeight.current = Math.floor((frameWidth.current / videoWidth) * videoHeight);

    videoRef.current.currentTime = initialRange[1];
    videoRef.current.playbackRate = playbackSpeed;
  };

  const handleDurationChange = () => {
    const video = videoRef.current;
    if (!video || processingRef.current) return;

    const d = video.duration;
    if (Number.isFinite(d) && d > 0 && d < 10000) {
      if (!Number.isFinite(duration) || duration <= 0 || Math.abs(d - duration) > 0.25) {
        setDuration(d);
        durationRef.current = d;

        if (!userTouchedTrimRef.current) {
          const nextRange = computeInitialRange(d, initialTrimStartSec, initialTrimEndSec);
          setTimeRange(nextRange);
          timeRangeRef.current = nextRange;
        } else {
          const [start, center, end] = timeRangeRef.current;
          if (!Number.isFinite(end) || end <= 0 || end > d) {
            const clampedStart = Math.max(0, Math.min(start, Math.max(0, d - 0.1)));
            const clampedEnd = Math.min(d, Math.max(clampedStart + 0.1, end || d));
            const clampedCenter = Math.max(clampedStart, Math.min(clampedEnd, center));
            const nextRange: [number, number, number] = [clampedStart, clampedCenter, clampedEnd];
            setTimeRange(nextRange);
            timeRangeRef.current = nextRange;
          }
        }
      }
    }
  };

  const handleTimeUpdate = () => {
    if (processingRef.current || !isLoaded || !videoRef.current) return;

    const [start, , end] = timeRangeRef.current;
    const cur = videoRef.current.currentTime;
    if (Number.isFinite(cur)) {
      setCurrentTime(cur);
    }

    if (isPlaying && Number.isFinite(end) && cur >= end) {
      videoRef.current.currentTime = start;
    }
  };

  const togglePlay = () => {
    if (!videoRef.current || !isLoaded) return;
    if (isPlaying) {
      videoRef.current.pause();
      setIsPlaying(false);
    } else {
      const [start, , end] = timeRangeRef.current;
      if (videoRef.current.currentTime < start || videoRef.current.currentTime >= end) {
        videoRef.current.currentTime = start;
      }
      videoRef.current.playbackRate = playbackSpeed;
      videoRef.current.play();
      setIsPlaying(true);
    }
  };

  const changeSpeed = (speed: number) => {
    setPlaybackSpeed(speed);
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  };

  const scrubPlayheadToClientX = (clientX: number) => {
    if (!sliderContainerRef.current || duration <= 0 || !videoRef.current) return;
    const rect = sliderContainerRef.current.getBoundingClientRect();
    const percentage = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const clickedTime = percentage * duration;

    if (isPlaying) {
      videoRef.current.pause();
      setIsPlaying(false);
    }
    videoRef.current.currentTime = clickedTime;
    setCurrentTime(clickedTime);
  };

  const handleTrackPointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.classList.contains('MuiSlider-thumb') || target.closest('.MuiSlider-thumb')) {
      isDraggingThumbRef.current = true;
      return;
    }

    e.stopPropagation();
    e.preventDefault();
    isDraggingThumbRef.current = false;

    scrubPlayheadToClientX(e.clientX);

    const onPointerMove = (moveEvt: PointerEvent) => {
      scrubPlayheadToClientX(moveEvt.clientX);
    };
    const onPointerUp = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  };

  const handleSliderChange = (_: Event, newValue: number | number[], activeThumb: number) => {
    if (!isDraggingThumbRef.current || !Array.isArray(newValue)) return;

    userTouchedTrimRef.current = true;

    if (videoRef.current && isPlaying) {
      videoRef.current.pause();
      setIsPlaying(false);
    }

    if (showCenterControl && newValue.length === 3) {
      let [start, middle, end] = newValue as [number, number, number];
      if (activeThumb === 0) {
        if (start > middle) middle = start;
        if (middle > end) end = middle;
        if (videoRef.current) videoRef.current.currentTime = start;
      } else if (activeThumb === 1) {
        if (middle < start) start = middle;
        if (middle > end) end = middle;
        if (videoRef.current) videoRef.current.currentTime = middle;
      } else if (activeThumb === 2) {
        if (end < middle) middle = end;
        if (middle < start) start = middle;
        if (videoRef.current) videoRef.current.currentTime = end;
      }
      const updated: [number, number, number] = [start, middle, end];
      setTimeRange(updated);
      timeRangeRef.current = updated;
    } else if (newValue.length >= 2) {
      const mid = (newValue[0] + newValue[1]) / 2;
      const updated: [number, number, number] = [newValue[0], mid, newValue[1]];
      setTimeRange(updated);
      timeRangeRef.current = updated;
      if (videoRef.current) {
        videoRef.current.currentTime = activeThumb === 0 ? newValue[0] : newValue[1];
      }
    }
  };

  const setAsCenterView = () => {
    if (!videoRef.current) return;
    userTouchedTrimRef.current = true;
    const cur = videoRef.current.currentTime;
    let [start, , end] = timeRangeRef.current;

    if (cur < start) start = cur;
    if (cur > end) end = cur;

    const updatedRange: [number, number, number] = [start, cur, end];
    setTimeRange(updatedRange);
    timeRangeRef.current = updatedRange;
  };

  const equalizeDurations = () => {
    userTouchedTrimRef.current = true;
    const [start, center, end] = timeRangeRef.current;
    const leftDur = center - start;
    const rightDur = end - center;
    const minRadius = Math.min(leftDur, rightDur);

    const newStart = Math.max(0, center - minRadius);
    const newEnd = Math.min(duration, center + minRadius);

    const updatedRange: [number, number, number] = [newStart, center, newEnd];
    setTimeRange(updatedRange);
    timeRangeRef.current = updatedRange;
    return updatedRange;
  };

  const jumpToCenter = () => {
    if (videoRef.current) {
      videoRef.current.currentTime = timeRangeRef.current[1];
      if (isPlaying) {
        videoRef.current.pause();
        setIsPlaying(false);
      }
    }
  };

  const stepFrame = (deltaFrames: number) => {
    if (!videoRef.current) return;
    if (isPlaying) {
      videoRef.current.pause();
      setIsPlaying(false);
    }

    const newTime = Math.max(
      0,
      Math.min(duration, videoRef.current.currentTime + deltaFrames * FRAME_STEP)
    );
    videoRef.current.currentTime = newTime;
    setCurrentTime(newTime);
  };

  const toggleBlinkAtCurrentTime = () => {
    if (!videoRef.current) return;
    const cur = videoRef.current.currentTime;
    setBlinkTimes((prev) => {
      const existing = prev.findIndex((b) => Math.abs(b - cur) < 0.08);
      if (existing >= 0) {
        return prev.filter((_, idx) => idx !== existing);
      }
      return [...prev, cur];
    });
  };

  const applyBlinkMicroShift = (rawTime: number): number => {
    if (blinkTimes.length === 0) return rawTime;

    const BLINK_WINDOW = 0.12;
    const SHIFT_OFFSET = 0.16;

    for (const bTime of blinkTimes) {
      if (Math.abs(rawTime - bTime) <= BLINK_WINDOW) {
        if (rawTime <= bTime) {
          return Math.max(0, bTime - SHIFT_OFFSET);
        } else {
          return Math.min(duration, bTime + SHIFT_OFFSET);
        }
      }
    }
    return rawTime;
  };

  const captureCurrentFrameAndAdvance = () => {
    if (!processingRef.current || !videoRef.current) return;

    window.setTimeout(() => {
      if (!processingRef.current || !videoRef.current) return;

      const frame = createFrame();
      setVideoFrames((prev) => [...prev, frame]);

      const [startTime, centerTime, endTime] = timeRangeRef.current;
      const totalFrames = expectedNumberOfFrames.current;
      const halfFrames = totalFrames / 2;

      if (frameIndexRef.current < totalFrames - 1) {
        frameIndexRef.current += 1;
        const idx = frameIndexRef.current;

        updateProgress(idx / totalFrames, 'Extracting video frames ...');

        let rawTime = 0;
        if (!showCenterControl) {
          const step = totalFrames > 1 ? (endTime - startTime) / (totalFrames - 1) : 0;
          rawTime = startTime + idx * step;
        } else {
          if (idx <= halfFrames) {
            const leftStep = halfFrames > 0 ? (centerTime - startTime) / halfFrames : 0;
            rawTime = startTime + idx * leftStep;
          } else {
            const rightStep = halfFrames > 0 ? (endTime - centerTime) / halfFrames : 0;
            rawTime = centerTime + (idx - halfFrames) * rightStep;
          }
        }

        const shiftedTime = Math.max(0, Math.min(duration, applyBlinkMicroShift(rawTime)));
        if (Math.abs(videoRef.current.currentTime - shiftedTime) < 0.002) {
          captureStepRef.current();
        } else {
          videoRef.current.currentTime = shiftedTime;
        }
      } else {
        processingRef.current = false;
        updateProgress(1);
        setProcessing(false);
      }
    }, 20);
  };

  captureStepRef.current = captureCurrentFrameAndAdvance;

  const startExtraction = (rangeToUse = timeRangeRef.current, shouldAdvance = true) => {
    if (!videoRef.current || !isLoaded) return;
    advanceAfterExtractRef.current = shouldAdvance;
    processingRef.current = true;
    setProcessing(true);
    setIsPlaying(false);
    videoRef.current.pause();
    videoRef.current.playbackRate = 1.0;
    setVideoFrames(NoFrames);

    timeRangeRef.current = rangeToUse;
    const [startTime, , endTime] = rangeToUse;
    const totalDuration = Math.max(0.1, endTime - startTime);

    const totalFramesInSegment = Math.floor(totalDuration * ASSUMED_FPS);
    const numberOfFramesToExtract = Math.ceil(totalFramesInSegment / COLS) * COLS;
    expectedNumberOfFrames.current = Math.max(COLS, Math.min(numberOfFramesToExtract, 48));

    frameIndexRef.current = 0;
    updateProgress(0, 'Extracting video frames ...');

    const initialSeek = Math.max(0, Math.min(duration, applyBlinkMicroShift(startTime)));
    if (Math.abs(videoRef.current.currentTime - initialSeek) < 0.002) {
      captureStepRef.current();
    } else {
      videoRef.current.currentTime = initialSeek;
    }
  };

  useImperativeHandle(extractorRef, () => ({
    ensureExtracted: () => {
      return new Promise<HTMLCanvasElement[] | null>((resolve) => {
        if (!isLoaded || !videoRef.current) {
          resolve(sequenceFrames && sequenceFrames.length > 0 ? sequenceFrames : null);
          return;
        }

        const currentSig = buildTrimSignature(
          timeRangeRef.current,
          showCenterControl,
          blinkTimes,
          reverseOrder
        );
        if (
          lastExtractedSigRef.current === currentSig &&
          sequenceFrames &&
          sequenceFrames.length > 0
        ) {
          resolve(sequenceFrames);
          return;
        }

        pendingExtractResolversRef.current.push(resolve);
        startExtraction(timeRangeRef.current, false);
      });
    },
    getTrimState: () => {
      const dur = durationRef.current;
      if (!Number.isFinite(dur) || dur <= 0) return null;
      const [startSec, centerSec, endSec] = timeRangeRef.current;
      return {
        startSec,
        centerSec,
        endSec,
        durationSec: dur,
      };
    },
  }));

  const handleConfirmClick = () => {
    const currentSig = buildTrimSignature(
      timeRangeRef.current,
      showCenterControl,
      blinkTimes,
      reverseOrder
    );

    if (
      lastExtractedSigRef.current === currentSig &&
      sequenceFrames &&
      sequenceFrames.length > 0
    ) {
      onDone?.();
      return;
    }

    const [start, center, end] = timeRangeRef.current;
    const leftSec = center - start;
    const rightSec = end - center;
    const isImbalanced = Math.abs(leftSec - rightSec) > 0.3;

    if (showCenterControl && isImbalanced) {
      setShowImbalanceWarning(true);
    } else {
      startExtraction(timeRangeRef.current, true);
    }
  };

  const handleBalanceAndExtract = () => {
    setShowImbalanceWarning(false);
    const balancedRange = equalizeDurations();
    startExtraction(balancedRange, true);
  };

  const handleExtractImbalanced = () => {
    setShowImbalanceWarning(false);
    startExtraction(timeRangeRef.current, true);
  };

  const onVideoSeeked = () => {
    if (!processingRef.current) return;
    captureStepRef.current();
  };

  useEffect(() => {
    const activeFile = initialFile || files?.[0];
    if (!activeFile) return;

    if (videoRef.current?.src && videoRef.current.src.startsWith('blob:')) {
      URL.revokeObjectURL(videoRef.current.src);
      videoRef.current.src = '';
    }

    processingRef.current = false;
    userTouchedTrimRef.current = false;
    setIsLoaded(false);
    setProcessing(false);
    setIsPlaying(false);
    setIsExpanded(false);
    setShowImbalanceWarning(false);
    setBlinkTimes([]);
    setVideoFrames(NoFrames);
    lastExtractedSigRef.current = '';

    const url = URL.createObjectURL(activeFile);
    if (videoRef.current) {
      videoRef.current.src = url;
    }

    setSourceInfo({ title: activeFile.name, sourceType: 'file' });
  }, [files, initialFile, setSourceInfo]);

  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    if (videoFrames.length > 0 && videoFrames.length >= expectedNumberOfFrames.current) {
      const orderedFrames = reverseOrder ? [...videoFrames].reverse() : videoFrames;
      lastExtractedSigRef.current = buildTrimSignature(
        timeRangeRef.current,
        showCenterControl,
        blinkTimes,
        reverseOrder
      );
      setSourceFrames(orderedFrames);
      setFrames(orderedFrames);
      setVideoFrames(NoFrames);

      const resolvers = pendingExtractResolversRef.current.splice(0);
      resolvers.forEach((fn) => fn(orderedFrames));

      if (advanceAfterExtractRef.current) {
        advanceAfterExtractRef.current = false;
        onDoneRef.current?.();
      }
    }
  }, [videoFrames, showCenterControl, blinkTimes, reverseOrder, setSourceFrames, setFrames]);

  const currentFrameNum = Math.floor(currentTime * ASSUMED_FPS);
  const totalVideoFrames = Math.floor(duration * ASSUMED_FPS);
  const selectedDuration = (timeRange[2] - timeRange[0]).toFixed(2);
  const playheadPercent =
    duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;

  const leftSec = (timeRange[1] - timeRange[0]).toFixed(2);
  const rightSec = (timeRange[2] - timeRange[1]).toFixed(2);
  const isSpeedImbalanced = Math.abs(parseFloat(leftSec) - parseFloat(rightSec)) > 0.3;

  const sliderValues = showCenterControl ? timeRange : [timeRange[0], timeRange[2]];
  const currentSig = buildTrimSignature(timeRange, showCenterControl, blinkTimes, reverseOrder);
  const hasUnextractedChanges =
    lastExtractedSigRef.current !== currentSig || !sequenceFrames || sequenceFrames.length === 0;

  return (
    <div
      className="flex flex-col items-center md:items-start gap-3 max-w-full"
      style={{ display: activated ? 'flex' : 'none' }}
    >
      {!hideFileInput && (
        <>
          <h2>Please select a video file</h2>
          <input
            ref={inputRef}
            type="file"
            accept="video/*"
            disabled={processing}
            className="file-input h-auto w-full sm:w-96 mt-1"
            onChange={(e) => setFiles(e.target.files)}
          />
        </>
      )}

      {/* Video Player */}
      <div
        className={`relative bg-black rounded-lg overflow-hidden border border-base-300 transition-all ${
          isExpanded ? 'w-full max-w-4xl' : 'w-full max-w-2xl'
        } ${isLoaded ? 'block' : 'hidden'}`}
      >
        <video
          ref={videoRef}
          muted
          playsInline
          className="w-full max-h-[60vh] object-contain mx-auto"
          onLoadedMetadata={onVideoMetadataLoaded}
          onDurationChange={handleDurationChange}
          onTimeUpdate={handleTimeUpdate}
          onSeeked={onVideoSeeked}
        />

        <button
          type="button"
          className="btn btn-xs btn-ghost bg-black/60 text-white absolute top-2 right-2"
          onClick={() => setIsExpanded((e) => !e)}
        >
          {isExpanded ? 'Compact' : 'Expand'}
        </button>
      </div>

      {isLoaded && (
        <div className="w-full max-w-3xl flex flex-col gap-3 bg-base-200/70 p-4 rounded-xl border border-base-300">
          {/* Transport & Frame Step Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={processing}
                onClick={togglePlay}
              >
                {isPlaying ? '⏸ Pause' : '▶ Play'}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                disabled={processing}
                onClick={() => stepFrame(-1)}
              >
                ◀ -1f
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                disabled={processing}
                onClick={() => stepFrame(1)}
              >
                +1f ▶
              </button>
              {[0.5, 1, 2].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  className={`btn btn-xs ${playbackSpeed === spd ? 'btn-secondary' : 'btn-ghost'}`}
                  onClick={() => changeSpeed(spd)}
                >
                  {spd}x
                </button>
              ))}
            </div>

            <div className="text-xs font-mono opacity-80">
              {currentTime.toFixed(2)}s / {duration.toFixed(2)}s (Frame {currentFrameNum}/
              {totalVideoFrames}) • Segment: <strong>{selectedDuration}s</strong>
            </div>
          </div>

          {/* Range Slider with Click/Drag Yellow Playhead Scrubbing */}
          <div className="px-2 pt-3 pb-1">
            <div
              ref={sliderContainerRef}
              onPointerDownCapture={handleTrackPointerDownCapture}
              className="relative w-full select-none touch-none cursor-pointer"
            >
              {duration > 0 && (
                <div
                  className="absolute -top-2 -bottom-2 w-0.5 bg-amber-400 pointer-events-none z-10 shadow-[0_0_6px_rgba(251,191,36,0.9)]"
                  style={{ left: `${playheadPercent}%` }}
                />
              )}
              <StyledSlider
                showcenter={showCenterControl ? 'true' : 'false'}
                value={sliderValues}
                min={0}
                max={duration || 1}
                step={0.01}
                disabled={processing}
                valueLabelDisplay="auto"
                valueLabelFormat={(v) => `${v.toFixed(2)}s`}
                onChange={handleSliderChange}
              />
            </div>
          </div>

          {/* Center-View & Blink Avoidance Tools */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <label className="cursor-pointer flex items-center gap-1.5 font-medium">
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs checkbox-warning"
                  checked={showCenterControl}
                  onChange={(e) => setShowCenterControl(e.target.checked)}
                />
                <span>Center-View Anchor</span>
              </label>

              {showCenterControl && (
                <>
                  <button
                    type="button"
                    className="btn btn-xs btn-warning btn-outline"
                    onClick={setAsCenterView}
                  >
                    Set Center Here
                  </button>
                  <button type="button" className="btn btn-xs btn-ghost" onClick={jumpToCenter}>
                    Jump to Center
                  </button>
                  {isSpeedImbalanced && (
                    <button
                      type="button"
                      className="btn btn-xs btn-info btn-outline"
                      onClick={equalizeDurations}
                    >
                      Balance L/R ({leftSec}s vs {rightSec}s)
                    </button>
                  )}
                </>
              )}

              <button
                type="button"
                className="btn btn-xs btn-ghost"
                onClick={toggleBlinkAtCurrentTime}
              >
                👁 Flag Blink ({blinkTimes.length})
              </button>
            </div>

            <div className="flex items-center gap-2">
              {hasUnextractedChanges ? (
                <span className="text-[11px] text-warning font-medium">
                  Changes ready to extract
                </span>
              ) : (
                <span className="text-[11px] text-success font-medium">
                  ✓ {sequenceFrames?.length} frames extracted
                </span>
              )}

              <IconButton
                tooltip={
                  hasUnextractedChanges
                    ? 'Extract frames & continue to Focus'
                    : 'Continue to Focus / Parallax'
                }
                iconType="tick"
                buttonClassName="btn-success"
                disabled={processing}
                onClick={handleConfirmClick}
              />
            </div>
          </div>

          {showImbalanceWarning && (
            <div className="p-3 rounded-lg bg-warning/15 border border-warning flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>
                Left ({leftSec}s) and right ({rightSec}s) durations differ—balance around center view?
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-xs btn-warning"
                  onClick={handleBalanceAndExtract}
                >
                  Balance &amp; Extract
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={handleExtractImbalanced}
                >
                  Extract As-Is
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const VideoFramesExtractor = Object.assign(VideoFramesExtractorComponent, {
  title: 'Extract video frames',
});