import { useRef } from "react";

export const SIDE_WIDTH = { default: 200, min: 160, max: 480 } as const;

/** 左のメニューの幅を範囲に収める(保存した値がおかしければ既定) */
export const clampSide = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(SIDE_WIDTH.max, Math.max(SIDE_WIDTH.min, Math.round(v))) : SIDE_WIDTH.default;

/** 専用ページの名前がすべて収まる幅 */
function fitWidth(side: HTMLElement): number {
  const extra = [...side.querySelectorAll<HTMLElement>(".nav-sub .nav")].map((b) => {
    const text = document.createRange();
    text.selectNodeContents(b);
    const css = getComputedStyle(b);
    const around = side.offsetWidth - b.clientWidth + parseFloat(css.paddingLeft) + parseFloat(css.paddingRight);
    return Math.ceil(text.getBoundingClientRect().width + around) + 1;
  });
  return clampSide(Math.max(SIDE_WIDTH.default, ...extra));
}

/**
 * 左のメニューの右端の境目。ドラッグ(か ← → キー)で幅を変え、ダブルクリックで名前がすべて見える幅に合わせる。
 * onChange は動かしている間、onCommit は決まったとき(保存する)
 */
export function SideResizer(props: { width: number; onChange: (w: number) => void; onCommit: (w: number) => void }) {
  const drag = useRef<{ x: number; from: number; now: number } | null>(null);
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (d && d.now !== d.from) props.onCommit(d.now);
  };
  return (
    <div
      className="side-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="左のメニューの幅"
      aria-valuenow={props.width}
      aria-valuemin={SIDE_WIDTH.min}
      aria-valuemax={SIDE_WIDTH.max}
      tabIndex={0}
      title="ドラッグで幅を変える · ダブルクリックで名前に合わせる"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        // 狭いウィンドウでは設定より細く出ているので、見えている幅から始める
        const from = clampSide(e.currentTarget.parentElement!.offsetWidth);
        drag.current = { x: e.clientX, from, now: from };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.now = clampSide(d.from + e.clientX - d.x);
        props.onChange(d.now);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={(e) => props.onCommit(fitWidth(e.currentTarget.parentElement!))}
      onKeyDown={(e) => {
        const step = e.key === "ArrowRight" ? 10 : e.key === "ArrowLeft" ? -10 : 0;
        if (!step) return;
        e.preventDefault();
        props.onCommit(clampSide(props.width + step));
      }}
    />
  );
}
