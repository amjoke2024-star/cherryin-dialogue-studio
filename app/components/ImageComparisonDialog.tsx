"use client";

import { useEffect, useRef, useState } from "react";

export type ComparisonItem = {
  key: string;
  src: string;
  label: string;
  prompt: string;
};

type CompareMode = "slider" | "side-by-side";

export default function ImageComparisonDialog({
  open,
  items,
  onClose,
}: {
  open: boolean;
  items: ComparisonItem[];
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<CompareMode>("slider");
  const [split, setSplit] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [blinking, setBlinking] = useState(false);
  const dragState = useRef<{
    type: "pan" | "split";
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    rectLeft: number;
    rectWidth: number;
  } | null>(null);
  const sliderStageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog?.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSplit(50);
    setBlinking(false);
  }, [open, items[0]?.key, items[1]?.key]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === "Space" && !event.repeat) {
        event.preventDefault();
        setBlinking(true);
      } else if (event.key === "0") {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      } else if (event.key === "1") {
        setMode("slider");
      } else if (event.key === "2") {
        setMode("side-by-side");
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        event.preventDefault();
        setBlinking(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [open]);

  if (!open || items.length !== 2) return null;

  const [first, second] = items;

  const adjustZoom = (delta: number) => {
    setZoom((prev) => {
      const next = Math.max(1, Math.min(4, Number((prev + delta).toFixed(2))));
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleWheel = (event: React.WheelEvent) => {
    event.preventDefault();
    adjustZoom(event.deltaY < 0 ? 0.25 : -0.25);
  };

  const startPan = (event: React.PointerEvent) => {
    if (zoom <= 1) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragState.current = {
      type: "pan",
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
      rectLeft: 0,
      rectWidth: 1,
    };
  };

  const startSplit = (event: React.PointerEvent) => {
    event.stopPropagation();
    const rect = sliderStageRef.current?.getBoundingClientRect();
    if (!rect) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragState.current = {
      type: "split",
      startX: event.clientX,
      startY: event.clientY,
      originX: split,
      originY: 0,
      rectLeft: rect.left,
      rectWidth: Math.max(1, rect.width),
    };
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const drag = dragState.current;
    if (!drag) return;
    if (drag.type === "split") {
      const ratio = ((event.clientX - drag.rectLeft) / drag.rectWidth) * 100;
      setSplit(Math.max(0, Math.min(100, ratio)));
    } else {
      setPan({
        x: drag.originX + (event.clientX - drag.startX),
        y: drag.originY + (event.clientY - drag.startY),
      });
    }
  };

  const endDrag = () => {
    dragState.current = null;
  };

  const imageTransform = {
    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
    cursor: zoom > 1 ? "grab" : "default",
  };

  return (
    <dialog
      ref={dialogRef}
      className="comparison-dialog comparison-dialog-enhanced"
      aria-labelledby="comparison-title"
      onClose={onClose}
    >
      <header className="comparison-toolbar">
        <div className="comparison-toolbar-left">
          <h2 id="comparison-title">图片对比</h2>
          <div className="comparison-mode-tabs" role="tablist" aria-label="对比视图">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "slider"}
              className={mode === "slider" ? "active" : ""}
              onClick={() => setMode("slider")}
            >
              卷帘对比
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "side-by-side"}
              className={mode === "side-by-side" ? "active" : ""}
              onClick={() => setMode("side-by-side")}
            >
              并排对比
            </button>
          </div>
        </div>
        <div className="comparison-toolbar-right">
          <span className="comparison-hint">滚轮同步缩放 · 按住空格瞬切 A/B</span>
          <div className="comparison-zoom-controls">
            <button type="button" onClick={() => adjustZoom(-0.5)} disabled={zoom <= 1} aria-label="缩小">
              −
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              title="点击复位 100%（快捷键 0）"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button type="button" onClick={() => adjustZoom(0.5)} disabled={zoom >= 4} aria-label="放大">
              +
            </button>
          </div>
          <button type="button" autoFocus onClick={() => dialogRef.current?.close()}>
            关闭
          </button>
        </div>
      </header>

      {mode === "slider" ? (
        <div className="comparison-slider-wrap">
          <div
            ref={sliderStageRef}
            className="comparison-slider-stage"
            onWheel={handleWheel}
            onPointerDown={startPan}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <img
              src={second.src}
              alt={`图 B · ${second.label}`}
              className="comparison-stage-img"
              style={imageTransform}
              draggable={false}
            />
            <div
              className="comparison-slider-overlay"
              style={{
                clipPath: blinking
                  ? "inset(0 0 0 0)"
                  : `inset(0 ${100 - split}% 0 0)`,
              }}
            >
              <img
                src={first.src}
                alt={`图 A · ${first.label}`}
                className="comparison-stage-img"
                style={imageTransform}
                draggable={false}
              />
            </div>
            {!blinking && (
              <div
                className="comparison-divider"
                style={{ left: `${split}%` }}
                onPointerDown={startSplit}
                role="slider"
                aria-label="卷帘对比分割线"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(split)}
                tabIndex={0}
              >
                <span className="comparison-divider-handle">↔</span>
              </div>
            )}
            <span className="comparison-badge comparison-badge-left">
              A · {first.label}{blinking ? "（瞬切中）" : ""}
            </span>
            {!blinking && (
              <span className="comparison-badge comparison-badge-right">
                B · {second.label}
              </span>
            )}
          </div>
          <div className="comparison-slider-captions">
            <div>
              <strong>A · {first.label}</strong>
              <span>{first.prompt}</span>
            </div>
            <div>
              <strong>B · {second.label}</strong>
              <span>{second.prompt}</span>
            </div>
          </div>
        </div>
      ) : (
        <div
          className="comparison-grid comparison-grid-zoomable"
          onWheel={handleWheel}
          onPointerDown={startPan}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          {items.map((item, idx) => (
            <figure key={item.key}>
              <div className="comparison-cell-viewport">
                <img
                  src={blinking ? first.src : item.src}
                  alt={`对比图 · ${idx === 0 ? "A" : "B"}`}
                  style={imageTransform}
                  draggable={false}
                />
              </div>
              <figcaption>
                <small>{idx === 0 ? "A" : "B"} · {item.label}</small>
                <span>{item.prompt}</span>
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </dialog>
  );
}
