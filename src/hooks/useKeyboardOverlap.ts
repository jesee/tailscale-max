import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Keyboard, Platform, type KeyboardEvent } from 'react-native';

export interface MeasurableInWindow {
  measureInWindow: (
    callback: (x: number, y: number, width: number, height: number) => void,
  ) => void;
}

/**
 * Computes how many dp of the container's bottom edge are hidden behind the
 * soft keyboard. All values are window coordinates in dp.
 */
export function computeKeyboardOverlap(
  containerY: number,
  containerHeight: number,
  keyboardTopY: number | null,
): number {
  if (keyboardTopY == null || !Number.isFinite(keyboardTopY)) {
    return 0;
  }
  const overlap = containerY + containerHeight - keyboardTopY;
  return overlap > 0 ? Math.round(overlap) : 0;
}

/**
 * Tracks the soft keyboard and returns the bottom padding needed so the
 * referenced container's content stays above the IME.
 *
 * Works for both edge-to-edge windows (Android 15+, where adjustResize no
 * longer shrinks the window) and legacy resizing windows (overlap is 0
 * because the container already ends above the keyboard).
 */
export function useKeyboardOverlap(containerRef: RefObject<MeasurableInWindow | null>) {
  const [overlap, setOverlap] = useState(0);
  const keyboardTopRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const recompute = useCallback(() => {
    const keyboardTop = keyboardTopRef.current;
    if (keyboardTop == null) {
      setOverlap(0);
      return;
    }
    const node = containerRef.current;
    if (!node || typeof node.measureInWindow !== 'function') {
      return;
    }
    node.measureInWindow((_x: number, y: number, _w: number, h: number) => {
      if (!mountedRef.current || keyboardTopRef.current == null) {
        return;
      }
      setOverlap(computeKeyboardOverlap(y, h, keyboardTopRef.current));
    });
  }, [containerRef]);

  useEffect(() => {
    mountedRef.current = true;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const onShow = (e: KeyboardEvent) => {
      keyboardTopRef.current = e?.endCoordinates?.screenY ?? null;
      recompute();
    };
    const onHide = () => {
      keyboardTopRef.current = null;
      setOverlap(0);
    };

    const showSub = Keyboard.addListener(showEvent, onShow);
    const hideSub = Keyboard.addListener(hideEvent, onHide);

    const metrics = typeof Keyboard.metrics === 'function' ? Keyboard.metrics() : undefined;
    if (metrics && Number.isFinite(metrics.screenY)) {
      keyboardTopRef.current = metrics.screenY;
      recompute();
    }

    return () => {
      mountedRef.current = false;
      showSub.remove();
      hideSub.remove();
    };
  }, [recompute]);

  return { keyboardOverlap: overlap, onContainerLayout: recompute };
}
