import React, { useEffect, useRef, useState } from 'react';

import { IconButton } from '@/components/common/IconButton';
import { LightFieldFocusViewer } from '@/components/common/LightFieldFocusViewer';
import { useSequence } from '@/components/editor/useSequence';

export interface LightFieldFocusEditorProps {
  activated?: boolean;
  onDone: () => void;
  commitOnChange?: boolean;
}

const LightFieldFocusEditorComponent = ({
  activated,
  onDone,
  commitOnChange = false,
}: LightFieldFocusEditorProps): JSX.Element | null => {
  const { focus, setFocus, frames } = useSequence();
  const [adjustedFocus, setAdjustedFocus] = useState<number>(focus ?? 0);

  const latestFocusRef = useRef<number>(adjustedFocus);
  latestFocusRef.current = adjustedFocus;

  const confirmedRef = useRef<boolean>(false);
  const wasActivatedRef = useRef<boolean>(false);

  useEffect(() => {
    if (activated && !wasActivatedRef.current) {
      confirmedRef.current = false;
      const initial = focus ?? 0;
      setAdjustedFocus(initial);
      latestFocusRef.current = initial;
    } else if (!activated && wasActivatedRef.current && !confirmedRef.current) {
      if (!commitOnChange) {
        setFocus(latestFocusRef.current);
      }
    }
    wasActivatedRef.current = Boolean(activated);
  }, [activated, focus, setFocus, commitOnChange]);

  // Keep slider synced if focus is hydrated asynchronously while already active in Event Mode
  useEffect(() => {
    if (activated && commitOnChange && (focus ?? 0) !== latestFocusRef.current) {
      const next = focus ?? 0;
      setAdjustedFocus(next);
      latestFocusRef.current = next;
    }
  }, [activated, commitOnChange, focus]);

  const onFocusChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVal = parseFloat(e.target.value);
    setAdjustedFocus(nextVal);
    latestFocusRef.current = nextVal;
    if (commitOnChange) {
      setFocus(nextVal);
    }
  };

  const onConfirm = () => {
    confirmedRef.current = true;
    setFocus(adjustedFocus);
    onDone();
  };

  if (!activated) return null;

  return (
    <div className="w-full max-w-3xl flex flex-col items-start gap-4">
      <div className="w-full flex items-center justify-between">
        <div>
          <h2 className="m-0">Adjust light field focus</h2>
          <p className="m-0 text-xs opacity-75 mt-1">
            Drag the slider below to set the zero-parallax focal plane ({adjustedFocus.toFixed(4)})
          </p>
        </div>
      </div>

      <div className="w-full">
        <LightFieldFocusViewer focus={adjustedFocus} frames={frames} />
      </div>

      <div className="w-full flex items-center gap-4 mt-2">
        <input
          type="range"
          className="range range-primary w-full"
          min="-0.025"
          max="0.025"
          step="0.0001"
          value={adjustedFocus}
          onChange={onFocusChange}
        />
        <span className="font-mono text-xs w-16 text-right shrink-0">
          {adjustedFocus.toFixed(4)}
        </span>
        <IconButton
          tooltip="Continue to Crop"
          iconType="tick"
          buttonClassName="btn-success"
          onClick={onConfirm}
        />
      </div>
    </div>
  );
};

export const LightFieldFocusEditor = Object.assign(LightFieldFocusEditorComponent, {
  title: 'Edit focus',
});