'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
// (useCallback is what makes the element-height ref below re-observe on
// remount - see useElementHeight.)

// A grab strip wide enough to actually hit. `touchAction: none` is required
// for pointer-drag on a touchpad/touchscreen - without it the browser claims
// the gesture for scrolling and the drag never starts.
const HANDLE_STYLE: React.CSSProperties = {
  width: 8,
  flex: '0 0 8px',
  alignSelf: 'stretch',
  cursor: 'col-resize',
  background: 'linear-gradient(to right, transparent 3px, #d8d6d1 3px, #d8d6d1 5px, transparent 5px)',
  touchAction: 'none',
  userSelect: 'none',
};

/**
 * A drag-resizable pane that holds its SHARE of a container.
 *
 * Ratio-based, not pixel-based, because the mockup specifies the layout in
 * proportions ("채팅 약 40%, 작업 영역 약 60%"). A pixel width would have to
 * be seeded from a measurement that does not exist on the first render, and
 * would silently stop honouring the proportion the moment the window
 * changed size.
 *
 * `minPx` is this pane's floor, `minOtherPx` is what it must leave behind -
 * together they stop a drag from collapsing either side.
 */
export function useSplitPane({
  container,
  defaultRatio,
  minPx,
  minOtherPx,
  edge,
}: {
  container: number;
  // Recomputed every render until the user drags. That lets the default
  // follow something measured - the preview panel defaults to the device
  // frame's width rather than to a fixed share of the window, so opening it
  // does not hand a 390px phone 800px of empty dotted background.
  defaultRatio: number;
  minPx: number;
  minOtherPx: number;
  edge: 'left' | 'right';
}) {
  // null until dragged: a number here means "the user has chosen", and their
  // choice must not be overwritten by the default drifting.
  const [ratio, setRatio] = useState<number | null>(null);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);

  const effective = ratio ?? defaultRatio;
  const max = Math.max(minPx, container - minOtherPx);
  const width = container > 0 ? Math.min(Math.max(container * effective, minPx), max) : 0;

  const commit = useCallback(
    (px: number) => {
      if (container <= 0) return;
      const clampedPx = Math.min(Math.max(px, minPx), Math.max(minPx, container - minOtherPx));
      setRatio(clampedPx / container);
    },
    [container, minPx, minOtherPx]
  );

  const handleProps = {
    className: 'drag-handle',
    // Inline, NOT from globals.css. A bare <div> with no width is 0px wide as
    // a flex item, so when the stylesheet did not reach the browser there was
    // literally nothing on screen to grab and resizing appeared dead - which
    // is exactly what happened in dev, where Turbopack kept serving a cached
    // globals.css. Size and cursor must ship with the component.
    style: HANDLE_STYLE,
    role: 'separator' as const,
    'aria-orientation': 'vertical' as const,
    tabIndex: 0,
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { startX: e.clientX, startWidth: width };
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      if (!drag.current) return;
      const delta = e.clientX - drag.current.startX;
      commit(drag.current.startWidth + (edge === 'left' ? -delta : delta));
    },
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => {
      drag.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    },
    onPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => {
      drag.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = e.key === 'ArrowLeft' ? -24 : e.key === 'ArrowRight' ? 24 : 0;
      if (!step) return;
      e.preventDefault();
      commit(width + (edge === 'left' ? -step : step));
    },
  };

  return { width, handleProps };
}

/**
 * Width of a drag-resizable panel, in px.
 *
 * `edge` says which side the handle sits on, which decides the sign of the
 * drag: a handle on a panel's LEFT edge grows the panel when the pointer
 * moves left, a handle on its RIGHT edge grows it when the pointer moves
 * right. Getting this backwards makes a resizer feel broken rather than
 * merely wrong, so it is a parameter rather than a guess.
 *
 * Pointer events (not mouse) and setPointerCapture: without capture, moving
 * the pointer faster than React re-renders drops it onto the iframe in the
 * preview panel, which swallows the events and leaves the drag stuck.
 */
export function useResizable({
  initial,
  min,
  max,
  edge,
}: {
  initial: number;
  min: number;
  max: number;
  edge: 'left' | 'right';
}) {
  const [width, setWidth] = useState(initial);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);

  // Clamped on read as well as on write: `max` is typically derived from the
  // window, so a window the user shrinks after dragging would otherwise keep
  // a width that no longer fits.
  const clamped = Math.min(Math.max(width, min), Math.max(min, max));

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { startX: e.clientX, startWidth: clamped };
    },
    [clamped]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!drag.current) return;
      const delta = e.clientX - drag.current.startX;
      const next = drag.current.startWidth + (edge === 'left' ? -delta : delta);
      setWidth(Math.min(Math.max(next, min), Math.max(min, max)));
    },
    [edge, min, max]
  );

  const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  // Keyboard resizing, because a drag handle is unreachable without a
  // pointer. Arrow keys move it in 24px steps once focused.
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = e.key === 'ArrowLeft' ? -24 : e.key === 'ArrowRight' ? 24 : 0;
      if (!step) return;
      e.preventDefault();
      setWidth((w) => {
        const next = w + (edge === 'left' ? -step : step);
        return Math.min(Math.max(next, min), Math.max(min, max));
      });
    },
    [edge, min, max]
  );

  const handleProps = {
    className: 'drag-handle',
    style: HANDLE_STYLE,
    role: 'separator' as const,
    'aria-orientation': 'vertical' as const,
    tabIndex: 0,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: onPointerUp,
    onKeyDown,
  };

  return { width: clamped, handleProps };
}

/**
 * The live content-box size of an element, via ResizeObserver.
 *
 * Two users: the preview canvas (its HEIGHT scales the device frame) and the
 * split container (its WIDTH caps how far the code panel can be dragged).
 *
 * The device scale deliberately uses height only: deriving it from the
 * panel's width too would be circular, because the panel's width is then
 * derived from the scale. Keeping the scale independent of width is what
 * makes the frame hold still when the code panel opens or closes.
 */
export function useElementSize<T extends HTMLElement>() {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);

  // A CALLBACK ref, not useRef + useEffect([]).
  //
  // The element this measures is conditionally rendered (the preview panel
  // can be closed), so it is unmounted and remounted as the user toggles the
  // panel. An effect with an empty dependency list runs once, on the
  // workspace's mount, and keeps observing the element from back then - which
  // after a toggle is a detached node that never resizes again. The detached
  // node did report height 0 on its way out, so the measurement was stuck at
  // 0 and the device frame rendered unscaled and overflowed its panel.
  //
  // React calls a callback ref with the new node on every remount, so the
  // observer follows the element instead of a snapshot of it.
  const ref = useCallback((node: T | null) => {
    observer.current?.disconnect();
    if (!node) return;
    observer.current = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
      }
    });
    observer.current.observe(node);
    // Seed it immediately: ResizeObserver fires asynchronously, and without
    // this the first paint after a remount still has the stale size. Padding
    // is subtracted so the seed is the same content-box size `contentRect`
    // will report, rather than a larger border-box one that would make the
    // frame jump on the next tick.
    const cs = getComputedStyle(node);
    setSize({
      width: node.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
      height: node.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
    });
  }, []);

  useEffect(() => () => observer.current?.disconnect(), []);

  return { ref, ...size };
}
