import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** 倍率。0 は「画面に合わせる」 */
const SCALES = [0, 1, 1.5, 2, 3, 4] as const;
const MINIMAP = 180;

/**
 * 画像を画面いっぱいに大きく表示する。
 * 倍率は「画面に合わせる」・等倍・1.5〜4倍から選べ、Ctrl+ホイールでも変えられる。
 * 拡大しているときは、ドラッグで動かせ、右下のミニマップで見ている範囲を示す(ミニマップを押すとそこへ移る)。
 * ← → キーで前後の画像、↑ ↓ キーで何枚目か(rows があるとき)、Esc で閉じる。
 */
export function ImageZoom(props: {
  items: { url: string; label: string; note?: string }[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  /** 同じモデルが続けて描いた画像の、何枚目か。↑ ↓ で切り替える */
  rows?: { label: string; onMove: (step: 1 | -1) => void };
}) {
  const { items, index, onIndex, onClose, rows } = props;
  const [scale, setScale] = useState<number>(0);
  const [pixelated, setPixelated] = useState(false);
  /** 画像の実寸。切り替えたときは、次の画像が読めるまで前の値のままにする(見ている位置と倍率を保つため) */
  const [natural, setNatural] = useState<[number, number] | null>(null);
  const [view, setView] = useState({ left: 0, top: 0, width: 1, height: 1 });
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  /** 倍率を変えたとき、この点(画像の 0〜1 の位置)を画面の同じ場所に保つ */
  const anchor = useRef<{ fx: number; fy: number; sx: number; sy: number } | null>(null);
  const n = items.length;
  const current = items[index];

  const fitScale = () => {
    const el = stage.current;
    if (!el || !natural) return 1;
    return Math.min(1, (el.clientWidth - 16) / natural[0], (el.clientHeight - 16) / natural[1]);
  };
  const shownScale = scale || fitScale();
  const zoomed = !!natural && scale > 0 && (natural[0] * scale > (stage.current?.clientWidth ?? 0) || natural[1] * scale > (stage.current?.clientHeight ?? 0));

  const measure = useCallback(() => {
    const el = stage.current;
    if (!el) return;
    setView({ left: el.scrollLeft, top: el.scrollTop, width: el.clientWidth, height: el.clientHeight });
  }, []);

  /** 倍率を変える。cx, cy は画面上で保つ点(省略すると見ている範囲の中心) */
  const changeScale = (next: number, cx?: number, cy?: number) => {
    const el = stage.current;
    if (el && natural) {
      const rect = el.getBoundingClientRect();
      const sx = cx === undefined ? el.clientWidth / 2 : cx - rect.left;
      const sy = cy === undefined ? el.clientHeight / 2 : cy - rect.top;
      const img = el.querySelector("img");
      const r = img?.getBoundingClientRect();
      if (r && r.width && r.height) anchor.current = { fx: (rect.left + sx - r.left) / r.width, fy: (rect.top + sy - r.top) / r.height, sx, sy };
    }
    setScale(next);
  };

  // 倍率を変えた後、保つ点が同じ場所に来るようにスクロールする
  useLayoutEffect(() => {
    const el = stage.current;
    const a = anchor.current;
    anchor.current = null;
    if (el && a && natural && scale > 0) {
      const img = el.querySelector("img");
      if (img) {
        el.scrollLeft = img.offsetLeft + a.fx * natural[0] * scale - a.sx;
        el.scrollTop = img.offsetTop + a.fy * natural[1] * scale - a.sy;
      }
    }
    measure();
  }, [scale, natural, measure]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      const side = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      const row = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (side && n > 1) {
        // 後ろの画面の欄や、拡大した画像のスクロールが動かないようにする
        e.preventDefault();
        onIndex((index + side + n) % n);
      }
      if (row && rows) {
        e.preventDefault();
        rows.onMove(row);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", measure);
    };
  }, [index, n, onIndex, onClose, measure, rows]);

  // Ctrl+ホイールで倍率を変える(ホイールだけならスクロール)
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const now = scale || fitScale();
      const next = Math.min(8, Math.max(0.1, now * (e.deltaY < 0 ? 1.25 : 0.8)));
      changeScale(Math.round(next * 100) / 100, e.clientX, e.clientY);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  if (!current) return null;

  const onPointerDown = (e: React.PointerEvent) => {
    if (!zoomed || !stage.current) return;
    drag.current = { x: e.clientX, y: e.clientY, left: stage.current.scrollLeft, top: stage.current.scrollTop, moved: false };
    stage.current.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !stage.current) return;
    if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) d.moved = true;
    stage.current.scrollLeft = d.left - (e.clientX - d.x);
    stage.current.scrollTop = d.top - (e.clientY - d.y);
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  // ミニマップ:画像全体を縮めて出し、見ている範囲を枠で示す
  const mm = natural ? MINIMAP / Math.max(natural[0], natural[1]) : 0;
  const img = stage.current?.querySelector("img");
  const offX = img?.offsetLeft ?? 0;
  const offY = img?.offsetTop ?? 0;
  const k = natural ? mm / shownScale : 0;
  const frame = natural && {
    left: Math.max(0, (view.left - offX) * k),
    top: Math.max(0, (view.top - offY) * k),
    width: Math.min(natural[0] * mm, view.width * k),
    height: Math.min(natural[1] * mm, view.height * k),
  };
  const jump = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!stage.current || !natural || (e.type === "pointermove" && e.buttons !== 1)) return;
    const r = e.currentTarget.getBoundingClientRect();
    const fx = (e.clientX - r.left) / (natural[0] * mm);
    const fy = (e.clientY - r.top) / (natural[1] * mm);
    stage.current.scrollLeft = offX + fx * natural[0] * shownScale - stage.current.clientWidth / 2;
    stage.current.scrollTop = offY + fy * natural[1] * shownScale - stage.current.clientHeight / 2;
  };

  const label = (s: number) => (s === 0 ? "画面に合わせる" : s === 1 ? "等倍" : `${s}倍`);

  return (
    <div className="zoom" onClick={onClose}>
      <div className="zoom-head" onClick={(e) => e.stopPropagation()}>
        <button disabled={n < 2} onClick={() => onIndex((index - 1 + n) % n)}>
          ←
        </button>
        <strong className="grow ellipsis">
          {current.label}
          {n > 1 && `(${index + 1}/${n})`}
          {natural && <span className="muted small-text">  {natural[0]}×{natural[1]} · {Math.round(shownScale * 100)}%</span>}
        </strong>
        {rows && (
          <>
            <button title="前の枚数(↑ キー)" onClick={() => rows.onMove(-1)}>
              ↑
            </button>
            <span className="small-text">{rows.label}</span>
            <button title="次の枚数(↓ キー)" onClick={() => rows.onMove(1)}>
              ↓
            </button>
          </>
        )}
        <div className="segmented">
          {SCALES.map((s) => (
            <button key={s} className={scale === s ? "active" : ""} onClick={() => changeScale(s)}>
              {label(s)}
            </button>
          ))}
        </div>
        <label className="check" title="拡大したときに、画素をぼかさずに四角いまま見せる">
          <input type="checkbox" checked={pixelated} onChange={(e) => setPixelated(e.target.checked)} />
          画素をそのまま
        </label>
        <button disabled={n < 2} onClick={() => onIndex((index + 1) % n)}>
          →
        </button>
        <button onClick={onClose}>閉じる</button>
      </div>
      <div
        ref={stage}
        className={`zoom-stage${scale > 0 ? " scaled" : ""}${zoomed ? " zoomed" : ""}`}
        onClick={(e) => e.stopPropagation()}
        onScroll={measure}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <img
          src={current.url}
          alt={current.label}
          draggable={false}
          style={{
            ...(scale > 0 && natural ? { width: natural[0] * scale, height: natural[1] * scale } : {}),
            imageRendering: pixelated ? "pixelated" : undefined,
          }}
          onLoad={(e) => setNatural([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
          onDoubleClick={(e) => changeScale(scale === 0 ? 1 : scale < 2 ? 2 : 0, e.clientX, e.clientY)}
        />
      </div>
      {zoomed && natural && frame && (
        <div className="minimap" onClick={(e) => e.stopPropagation()}>
          <div
            className="minimap-body"
            style={{ width: natural[0] * mm, height: natural[1] * mm }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              jump(e);
            }}
            onPointerMove={jump}
          >
            <img src={current.url} alt="" draggable={false} />
            <div className="minimap-frame" style={frame} />
          </div>
        </div>
      )}
      {current.note && (
        <div className="zoom-note" onClick={(e) => e.stopPropagation()}>
          {current.note}
        </div>
      )}
      <div className="zoom-hint" onClick={(e) => e.stopPropagation()}>
        {n > 1 && "← →:画像の切り替え · "}
        {rows && "↑ ↓:何枚目かの切り替え · "}
        ダブルクリック:等倍 → 2倍 → 画面に合わせる · Ctrl+ホイール:拡大・縮小 · ドラッグ:移動
      </div>
    </div>
  );
}
