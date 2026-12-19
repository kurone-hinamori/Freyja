import { useRef, useState } from "react";
import { type LayoutBox, newBox, staleBox } from "../../lib/moss";

type Bbox = LayoutBox["bbox"];

const KIND_LABEL: Record<LayoutBox["kind"], string> = { character: "人物", object: "物", text: "文字" };

/** 枠の短い名前(下絵と一覧に出す) */
export function boxLabel(b: LayoutBox): string {
  if (b.kind === "text") return `文字:${(b.text ?? "").replace(/\n/g, " ").slice(0, 12) || "(空)"}`;
  return `${KIND_LABEL[b.kind]}:${b.captionJa.slice(0, 10) || b.caption.slice(0, 14) || "(説明なし)"}`;
}

const MIN = 40;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * 絵の中に人物・物・文字の枠を置く(Notos の表紙の枠と同じ操作)。
 * 枠はドラッグで動かし、右下の角で大きさを変える。後ろの枠ほど手前に描かれる。
 */
export function LayoutEditor(props: {
  boxes: LayoutBox[];
  width: number;
  height: number;
  /** 下絵にする画像の URL */
  backdrop?: string;
  disabled?: boolean;
  onChange: (boxes: LayoutBox[]) => void;
}) {
  const { boxes, onChange } = props;
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<{ id: string; bbox: Bbox } | null>(null);
  const drag = useRef<{ id: string; mode: "move" | "resize"; x: number; y: number; bbox: Bbox; w: number; h: number } | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const sel = boxes.find((b) => b.id === selected);

  const update = (id: string, m: (b: LayoutBox) => LayoutBox) => onChange(boxes.map((b) => (b.id === id ? m(b) : b)));
  const add = (kind: LayoutBox["kind"]) => {
    const b = newBox(kind);
    onChange([...boxes, b]);
    setSelected(b.id);
  };
  const order = (id: string, d: number) => {
    const i = boxes.findIndex((b) => b.id === id);
    const j = i + d;
    if (i < 0 || j < 0 || j >= boxes.length) return;
    const list = [...boxes];
    [list[i], list[j]] = [list[j], list[i]];
    onChange(list);
  };

  const start = (b: LayoutBox, mode: "move" | "resize") => (e: React.PointerEvent) => {
    if (props.disabled) return;
    e.stopPropagation();
    e.preventDefault();
    const rect = canvas.current!.getBoundingClientRect();
    try {
      canvas.current!.setPointerCapture(e.pointerId);
    } catch {
      // 捕まえられなくても、枠の上で動かす分には困らない
    }
    drag.current = { id: b.id, mode, x: e.clientX, y: e.clientY, bbox: b.bbox, w: rect.width, h: rect.height };
    setSelected(b.id);
  };

  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dy = Math.round(((e.clientY - d.y) / d.h) * 1000);
    const dx = Math.round(((e.clientX - d.x) / d.w) * 1000);
    const [y0, x0, y1, x1] = d.bbox;
    let next: Bbox;
    if (d.mode === "move") {
      const my = clamp(dy, -y0, 1000 - y1);
      const mx = clamp(dx, -x0, 1000 - x1);
      next = [y0 + my, x0 + mx, y1 + my, x1 + mx];
    } else {
      next = [y0, x0, clamp(y1 + dy, y0 + MIN, 1000), clamp(x1 + dx, x0 + MIN, 1000)];
    }
    setDraft({ id: d.id, bbox: next });
  };

  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (d && draft?.id === d.id) update(d.id, (b) => ({ ...b, bbox: draft.bbox }));
    setDraft(null);
  };

  const shown = (b: LayoutBox) => (draft?.id === b.id ? draft.bbox : b.bbox);
  const wide = props.width >= props.height;

  return (
    <div className="art-layout">
      <div
        ref={canvas}
        className="art-canvas"
        style={{ aspectRatio: `${props.width} / ${props.height}`, width: wide ? 480 : 320 }}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onPointerDown={() => setSelected("")}
      >
        {props.backdrop && <img className="art-canvas-backdrop" src={props.backdrop} alt="" draggable={false} />}
        {boxes.map((b, i) => {
          const [y0, x0, y1, x1] = shown(b);
          return (
            <div
              key={b.id}
              className={`art-box art-box-${b.kind}${b.id === selected ? " selected" : ""}`}
              style={{ top: `${y0 / 10}%`, left: `${x0 / 10}%`, height: `${(y1 - y0) / 10}%`, width: `${(x1 - x0) / 10}%` }}
              onPointerDown={start(b, "move")}
              title={boxLabel(b)}
            >
              <span className="art-box-label">
                {i + 1} {boxLabel(b)}
              </span>
              <span className="art-box-handle" onPointerDown={start(b, "resize")} />
            </div>
          );
        })}
      </div>

      <div className="art-layout-side">
        <div className="row">
          <button className="small" disabled={props.disabled} onClick={() => add("character")}>
            ＋ 人物の枠
          </button>
          <button className="small" disabled={props.disabled} onClick={() => add("object")}>
            ＋ 物の枠
          </button>
          <button className="small" disabled={props.disabled} onClick={() => add("text")}>
            ＋ 文字の枠
          </button>
        </div>
        <p className="muted small-text">
          人物は実線、物は破線、文字は点線の枠です。ドラッグで動かし、右下の角で大きさを変えます。番号の大きい枠ほど手前に描かれます(背景の物から先に置いてください)。
        </p>
        {!boxes.length && <p className="muted small-text">枠がなければ、全体の説明だけで描きます。</p>}

        {sel && (
          <div className="art-box-detail">
            <div className="row">
              <strong className="grow">
                {boxes.indexOf(sel) + 1} {KIND_LABEL[sel.kind]}
              </strong>
              <button className="small" disabled={props.disabled || boxes.indexOf(sel) === 0} onClick={() => order(sel.id, -1)} title="奥へ">
                奥へ
              </button>
              <button className="small" disabled={props.disabled || boxes.indexOf(sel) === boxes.length - 1} onClick={() => order(sel.id, 1)} title="手前へ">
                手前へ
              </button>
              <button
                className="small"
                disabled={props.disabled}
                onClick={() => {
                  onChange(boxes.filter((b) => b.id !== sel.id));
                  setSelected("");
                }}
              >
                削除
              </button>
            </div>
            <label className="field">
              <span>種類</span>
              <select value={sel.kind} disabled={props.disabled} onChange={(e) => update(sel.id, (b) => ({ ...b, kind: e.target.value as LayoutBox["kind"], text: e.target.value === "text" ? (b.text ?? "") : undefined }))}>
                <option value="character">人物</option>
                <option value="object">物・背景の一部</option>
                <option value="text">文字</option>
              </select>
            </label>
            {sel.kind === "text" && (
              <label className="field">
                <span>描く文字(改行すると、その位置で行を分けます)</span>
                <textarea rows={2} value={sel.text ?? ""} disabled={props.disabled} onChange={(e) => update(sel.id, (b) => ({ ...b, text: e.target.value }))} />
              </label>
            )}
            <div className="art-bilingual">
              <label className="field">
                <span>{sel.kind === "text" ? "文字の見た目(日本語)" : sel.kind === "character" ? "人物の外見・ポーズ(日本語)" : "何を描くか(日本語)"}</span>
                <textarea rows={3} value={sel.captionJa} disabled={props.disabled} onChange={(e) => update(sel.id, (b) => ({ ...b, captionJa: e.target.value }))} />
              </label>
              <label className="field">
                <span>英語(生成に使います)</span>
                <textarea
                  rows={3}
                  className={`en${staleBox(sel) ? " art-stale" : ""}`}
                  value={sel.caption}
                  disabled={props.disabled}
                  onChange={(e) => update(sel.id, (b) => ({ ...b, caption: e.target.value, captionFrom: b.captionJa }))}
                />
              </label>
            </div>
            {staleBox(sel) && <span className="muted small-text">日本語を直しました。生成のときに英語へ訳し直します。</span>}
          </div>
        )}
      </div>
    </div>
  );
}
