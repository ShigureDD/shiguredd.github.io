import React, {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useRef,
  useState,
} from 'react';
import Mermaid from '@theme-original/Mermaid';
import type MermaidType from '@theme/Mermaid';
import type {WrapperProps} from '@docusaurus/types';
import {translate} from '@docusaurus/Translate';
import styles from './styles.module.css';

type Props = WrapperProps<typeof MermaidType>;

type View = {x: number; y: number; scale: number};

const INITIAL: View = {x: 0, y: 0, scale: 1};
const ZOOM_STEP = 1.25;
const MIN_SCALE = 0.5;
const MAX_SCALE = 4;
const PAN_STEP = 60;

const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

function Icon({d}: {d: string}): ReactNode {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false">
      <path d={d} />
    </svg>
  );
}

const ICONS = {
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  reset: 'M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5',
  zoomIn: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.35-4.35M11 8v6M8 11h6',
  zoomOut: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.35-4.35M8 11h6',
};

export default function MermaidWrapper(props: Props): ReactNode {
  const [view, setView] = useState<View>(INITIAL);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{id: number; x: number; y: number} | null>(null);

  const pan = useCallback(
    (dx: number, dy: number) => setView((v) => ({...v, x: v.x + dx, y: v.y + dy})),
    [],
  );
  const zoom = useCallback(
    (factor: number) =>
      setView((v) => {
        const scale = clampScale(v.scale * factor);
        const ratio = scale / v.scale;
        // Keep the point at the centre of the box fixed while zooming.
        return {scale, x: v.x * ratio, y: v.y * ratio};
      }),
    [],
  );
  const reset = useCallback(() => setView(INITIAL), []);

  // Mouse and pen drag to pan. Touch is left alone so the page still scrolls.
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    drag.current = {id: e.pointerId, x: e.clientX, y: e.clientY};
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    pan(e.clientX - d.x, e.clientY - d.y);
    drag.current = {id: d.id, x: e.clientX, y: e.clientY};
  };
  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
  };

  const label = {
    group: translate({
      id: 'theme.mermaid.controls.group',
      message: 'Diagram controls',
      description: 'Accessible name of the zoom and pan button group on Mermaid diagrams',
    }),
    up: translate({
      id: 'theme.mermaid.controls.panUp',
      message: 'Move diagram up',
      description: 'Mermaid diagram control: pan the diagram up',
    }),
    down: translate({
      id: 'theme.mermaid.controls.panDown',
      message: 'Move diagram down',
      description: 'Mermaid diagram control: pan the diagram down',
    }),
    left: translate({
      id: 'theme.mermaid.controls.panLeft',
      message: 'Move diagram left',
      description: 'Mermaid diagram control: pan the diagram left',
    }),
    right: translate({
      id: 'theme.mermaid.controls.panRight',
      message: 'Move diagram right',
      description: 'Mermaid diagram control: pan the diagram right',
    }),
    reset: translate({
      id: 'theme.mermaid.controls.reset',
      message: 'Reset view',
      description: 'Mermaid diagram control: reset zoom and position',
    }),
    zoomIn: translate({
      id: 'theme.mermaid.controls.zoomIn',
      message: 'Zoom in',
      description: 'Mermaid diagram control: zoom in',
    }),
    zoomOut: translate({
      id: 'theme.mermaid.controls.zoomOut',
      message: 'Zoom out',
      description: 'Mermaid diagram control: zoom out',
    }),
  };

  // Buttons move the view, so "Move up" shifts the diagram content upwards.
  const buttons: Array<{key: keyof typeof ICONS; area: string; onClick: () => void; disabled?: boolean}> = [
    {key: 'up', area: 'up', onClick: () => pan(0, -PAN_STEP)},
    {key: 'zoomIn', area: 'zin', onClick: () => zoom(ZOOM_STEP), disabled: view.scale >= MAX_SCALE},
    {key: 'left', area: 'left', onClick: () => pan(-PAN_STEP, 0)},
    {key: 'reset', area: 'reset', onClick: reset},
    {key: 'right', area: 'right', onClick: () => pan(PAN_STEP, 0)},
    {key: 'down', area: 'down', onClick: () => pan(0, PAN_STEP)},
    {key: 'zoomOut', area: 'zout', onClick: () => zoom(1 / ZOOM_STEP), disabled: view.scale <= MIN_SCALE},
  ];

  return (
    <div className={styles.wrapper}>
      <div
        className={`${styles.viewport} ${dragging ? styles.dragging : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}>
        <div
          className={`${styles.canvas} ${dragging ? styles.noTransition : ''}`}
          style={{transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`}}>
          <Mermaid {...props} />
        </div>
      </div>
      <div className={styles.controls} role="group" aria-label={label.group}>
        {buttons.map((b) => (
          <button
            key={b.key}
            type="button"
            className={styles.button}
            style={{gridArea: b.area}}
            onClick={b.onClick}
            disabled={b.disabled}
            aria-label={label[b.key]}
            title={label[b.key]}>
            <Icon d={ICONS[b.key]} />
          </button>
        ))}
      </div>
    </div>
  );
}
