import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { randomSeed } from "../../lib/useCompare";
import { ImageZoom } from "../ImageZoom";

// モデルの専用ページで共通に使う部品:seed・大きさ・NSFW の欄と、結果の並べ方。

export interface LabInput {
  seed: number;
  randomSeed: boolean;
  width: number;
  height: number;
  nsfw: boolean;
  /** 一度に描く枚数(ComfyUI のバッチサイズ) */
  batch: number;
}

export const DEFAULT_LAB_INPUT: LabInput = { seed: 1, randomSeed: true, width: 1024, height: 1024, nsfw: false, batch: 4 };

/** 枚数(バッチサイズ)の選択。生成のボタンの左に置く */
export function BatchSelect(props: { value: number; onChange: (n: number) => void; disabled?: boolean }) {
  return (
    <label className="field inline" title="ComfyUI のバッチサイズ。同じ seed から、この枚数を一度に描きます">
      <span>枚数</span>
      <select value={props.value} disabled={props.disabled} onChange={(e) => props.onChange(Number(e.target.value))}>
        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * バッチの画像を結果の並びにする。比べる組(あり・なしなど)は、同じ番号の画像が横に並ぶよう交互に入れる
 */
export function batchImages(groups: { label: string; images?: Uint8Array[]; note?: string }[]): LabImage[] {
  const present = groups.filter((g) => g.images?.length);
  const n = Math.max(0, ...present.map((g) => g.images!.length));
  const out: LabImage[] = [];
  for (let i = 0; i < n; i++)
    for (const g of present) {
      const png = g.images![i];
      if (png) out.push({ label: n > 1 ? `${g.label} #${i + 1}` : g.label, png, note: g.note });
    }
  return out;
}

const SIZES: { label: string; w: number; h: number }[] = [
  { label: "正方形", w: 1024, h: 1024 },
  { label: "縦 2:3", w: 832, h: 1248 },
  { label: "横 3:2", w: 1248, h: 832 },
  { label: "横 16:9", w: 1344, h: 768 },
  { label: "縦 9:16", w: 768, h: 1344 },
];

const clampSize = (v: number) => Math.min(4096, Math.max(64, Math.round((Number.isFinite(v) ? v : 1024) / 16) * 16));

/** 生成のたびの seed(毎回ランダムなら新しくする) */
export const nextSeed = (i: LabInput) => (i.randomSeed ? randomSeed() : i.seed);

export function LabControls(props: { value: LabInput; onChange: (v: LabInput) => void; disabled?: boolean; noSize?: boolean }) {
  const v = props.value;
  const set = (p: Partial<LabInput>) => props.onChange({ ...v, ...p });
  return (
    <>
      <div className="row">
        <label className="field inline">
          <span>seed</span>
          <input type="number" className="seed" value={v.seed} disabled={v.randomSeed || props.disabled} onChange={(e) => set({ seed: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={v.randomSeed} disabled={props.disabled} onChange={(e) => set({ randomSeed: e.target.checked })} />
          毎回ランダム
        </label>
        <span className="muted small-text">NSFW</span>
        <div className="segmented">
          <button className={!v.nsfw ? "active" : ""} disabled={props.disabled} onClick={() => set({ nsfw: false })}>
            OFF
          </button>
          <button className={v.nsfw ? "active" : ""} disabled={props.disabled} onClick={() => set({ nsfw: true })}>
            ON
          </button>
        </div>
      </div>
      {!props.noSize && (
        <div className="row">
          <label className="field inline">
            <span>幅</span>
            <input type="number" className="size" step={16} value={v.width} disabled={props.disabled} onChange={(e) => set({ width: Number(e.target.value) })} onBlur={() => set({ width: clampSize(v.width) })} />
          </label>
          <label className="field inline">
            <span>高さ</span>
            <input type="number" className="size" step={16} value={v.height} disabled={props.disabled} onChange={(e) => set({ height: Number(e.target.value) })} onBlur={() => set({ height: clampSize(v.height) })} />
          </label>
          {SIZES.map((sz) => (
            <button key={sz.label} className={`small${v.width === sz.w && v.height === sz.h ? " active" : ""}`} disabled={props.disabled} onClick={() => set({ width: sz.w, height: sz.h })}>
              {sz.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export interface LabImage {
  label: string;
  png: Uint8Array;
  /** 添える説明(使ったプロンプトなど) */
  note?: string;
}

/** PNG のバイト列を <img> の URL にする(使い終わったら片付ける) */
function useUrls(images: LabImage[]) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const made = images.map((im) => URL.createObjectURL(new Blob([im.png as BlobPart], { type: "image/png" })));
    setUrls(made);
    return () => made.forEach((u) => URL.revokeObjectURL(u));
  }, [images]);
  return urls;
}

/** 結果を並べる。押すと大きく表示する */
export function LabResults(props: { images: LabImage[]; caption?: string; columns?: number; actions?: (im: LabImage, i: number) => React.ReactNode }) {
  const urls = useUrls(props.images);
  const [zoom, setZoom] = useState<number | null>(null);
  const [saved, setSaved] = useState("");
  if (!props.images.length) return null;

  const saveImage = async (im: LabImage) => {
    const path = await save({ defaultPath: `${im.label.replace(/[\\/:*?"<>|\s]+/g, "_")}.png`, filters: [{ name: "PNG 画像", extensions: ["png"] }] });
    if (!path) return;
    await writeFile(path, im.png);
    setSaved(`保存しました:${path}`);
  };

  return (
    <section>
      {props.caption && <p className="muted small-text">{props.caption}</p>}
      {saved && <p className="muted small-text">{saved}</p>}
      <div className="results" style={{ gridTemplateColumns: `repeat(${props.columns ?? Math.min(props.images.length, 4)}, minmax(0, 1fr))` }}>
        {props.images.map((im, i) => (
          <figure key={i} className="result">
            <div className="result-image">{urls[i] && <img src={urls[i]} alt={im.label} onClick={() => setZoom(i)} />}</div>
            <figcaption>
              <div className="row tight">
                <strong className="grow">{im.label}</strong>
                {props.actions?.(im, i)}
                <button className="small" onClick={() => void saveImage(im)}>
                  画像を保存
                </button>
              </div>
              {im.note && <div className="prompt-text">{im.note}</div>}
            </figcaption>
          </figure>
        ))}
      </div>
      {zoom !== null && urls[zoom] && (
        <ImageZoom items={props.images.map((im, i) => ({ url: urls[i], label: im.label }))} index={zoom} onIndex={setZoom} onClose={() => setZoom(null)} />
      )}
    </section>
  );
}
