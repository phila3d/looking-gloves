import { useCallback, useEffect, useRef } from 'react';
import { Crop } from 'react-image-crop';
import { atom, useRecoilState } from 'recoil';

const sourceFramesAtom = atom<HTMLCanvasElement[] | undefined>({
  key: 'processors.sourceFrames',
  default: undefined,
});

const framesAtom = atom<HTMLCanvasElement[] | undefined>({
  key: 'processors.frames',
  default: undefined,
});

const focusAtom = atom({
  key: 'processors.focus',
  default: 0,
});

const enforceOrderAtom = atom({
  key: 'processors.enforceOrder',
  default: false,
});

const rangeAtom = atom<[number, number] | undefined>({
  key: 'processors.range',
  default: undefined,
});

const cropRegionAtom = atom<Crop | undefined>({
  key: 'processors.cropRegion',
  default: undefined,
});

export const focusScale = 10;

export const useSequence = () => {
  const [sourceFrames, setSourceFrames] = useRecoilState(sourceFramesAtom);
  const [frames, setFrames] = useRecoilState(framesAtom);
  const [focus, setFocus] = useRecoilState(focusAtom);
  const [enforceOrder, setEnforceOrderState] = useRecoilState(enforceOrderAtom);
  const [range, setRange] = useRecoilState(rangeAtom);
  const [cropRegion, setCropRegion] = useRecoilState(cropRegionAtom);

  const enforceOrderRef = useRef<boolean>(enforceOrder);
  enforceOrderRef.current = enforceOrder;

  const setEnforceOrder = useCallback(
    (value: boolean) => {
      enforceOrderRef.current = value;
      setEnforceOrderState(value);
    },
    [setEnforceOrderState]
  );

  const reset = useCallback(() => {
    enforceOrderRef.current = false;
    setSourceFrames(undefined);
    setFrames(undefined);
    setFocus(0);
    setEnforceOrderState(false);
    setRange(undefined);
    setCropRegion(undefined);
  }, [
    setSourceFrames,
    setFrames,
    setFocus,
    setEnforceOrderState,
    setRange,
    setCropRegion,
  ]);

  const setFocusValue = useCallback(
    (value: number) => {
      if (!enforceOrderRef.current) {
        setFocus(Math.abs(value));
        if (value < 0) {
          setFrames((prev) => (prev?.length ? [...prev].reverse() : prev));
        }
      } else {
        setFocus(value);
      }
    },
    [setFocus, setFrames]
  );

  // reset when allFrames changes
  useEffect(() => {
    if (sourceFrames && !range) {
      // select the middle 48 frames
      const middle = Math.floor(sourceFrames.length / 2 / 8) * 8;
      setRange([middle - 24, middle + 24]);
    }
  }, [sourceFrames, range, setRange]);

  return {
    sourceFrames,
    setSourceFrames,

    frames,
    setFrames,

    focus,
    setFocus: setFocusValue,

    range,
    setRange,

    cropRegion,
    setCropRegion,

    enforceOrder,
    setEnforceOrder,
    reset,
  };
};