import { type CSSProperties, type PointerEvent, useEffect, useRef, useState } from "react";

/** 画面の端からこの距離に入ると、一覧を送る(px) */
const EDGE = 48;
/** 一覧を送る速さの上限(1フレームの px) */
const SPEED = 14;

interface Drag {
  from: number;
  to: number;
  dy: number;
}

interface Start {
  pointer: number;
  y: number;
  scroll: number;
  scroller: HTMLElement | null;
  rows: { top: number; bottom: number }[];
  /** 行を1つ抜いたときに詰まる高さ(行の高さとすき間) */
  shift: number;
}

const scrollerOf = (el: HTMLElement): HTMLElement | null => {
  for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p;
  return null;
};

/**
 * 縦の一覧を、つまみのドラッグで並べ替える。動かしている間は見た目だけをずらし、放したときに onMove で並びを変える。
 * Esc で取りやめる。つまみは li の中に置く
 */
export function useDragSort(onMove: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const start = useRef<Start | null>(null);
  const now = useRef<Drag | null>(null);
  const y = useRef(0);
  const frame = useRef(0);

  const update = () => {
    const s = start.current;
    const d = now.current;
    if (!s || !d) return;
    const me = s.rows[d.from];
    // 一覧の外までは動かさない
    const moved = y.current - s.y + (s.scroller?.scrollTop ?? 0) - s.scroll;
    const dy = Math.min(s.rows[s.rows.length - 1].bottom - me.bottom, Math.max(s.rows[0].top - me.top, moved));
    let to = d.from;
    s.rows.forEach((r, i) => {
      const mid = (r.top + r.bottom) / 2;
      if (i > d.from && me.bottom + dy > mid) to = i;
      if (i < d.from && me.top + dy < mid && to >= d.from) to = i;
    });
    if (dy === d.dy && to === d.to) return;
    now.current = { from: d.from, to, dy };
    setDrag(now.current);
  };

  const tick = () => {
    const box = start.current?.scroller?.getBoundingClientRect();
    if (box) {
      const over = y.current < box.top + EDGE ? y.current - box.top - EDGE : y.current > box.bottom - EDGE ? y.current - box.bottom + EDGE : 0;
      if (over) {
        start.current!.scroller!.scrollTop += Math.max(-SPEED, Math.min(SPEED, over / 3));
        update();
      }
    }
    frame.current = requestAnimationFrame(tick);
  };

  const finish = (commit: boolean) => {
    const d = now.current;
    cancelAnimationFrame(frame.current);
    start.current = null;
    now.current = null;
    setDrag(null);
    if (commit && d && d.to !== d.from) onMove(d.from, d.to);
  };

  const active = drag !== null;
  useEffect(() => {
    if (!active) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      finish(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const handle = (index: number) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0 || start.current) return;
      const row = e.currentTarget.closest("li");
      const list = row?.parentElement;
      if (!row || !list) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const rows = [...list.children].map((c) => {
        const r = c.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      });
      const me = rows[index];
      const scroller = scrollerOf(row);
      const gap = rows.length > 1 ? rows[1].top - rows[0].bottom : 0;
      start.current = { pointer: e.pointerId, y: e.clientY, scroll: scroller?.scrollTop ?? 0, scroller, rows, shift: me.bottom - me.top + gap };
      y.current = e.clientY;
      now.current = { from: index, to: index, dy: 0 };
      setDrag(now.current);
      frame.current = requestAnimationFrame(tick);
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      if (start.current?.pointer !== e.pointerId) return;
      y.current = e.clientY;
      update();
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      if (start.current?.pointer === e.pointerId) finish(true);
    },
    onPointerCancel: (e: PointerEvent<HTMLElement>) => {
      if (start.current?.pointer === e.pointerId) finish(false);
    },
  });

  /** 行に付けるクラスと位置 */
  const row = (index: number): { className?: string; style?: CSSProperties } => {
    if (!drag) return {};
    if (index === drag.from) return { className: "dragging", style: { transform: `translateY(${drag.dy}px)` } };
    const shift = start.current?.shift ?? 0;
    const by = index > drag.from && index <= drag.to ? -shift : index < drag.from && index >= drag.to ? shift : 0;
    return { className: "sliding", style: { transform: `translateY(${by}px)` } };
  };

  return { handle, row };
}
