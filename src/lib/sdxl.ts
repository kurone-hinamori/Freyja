import type { ModelProfile } from "../types";
import { applyLoras, ENGINES, type ResolvedFiles, type Sampling } from "./comfy/engines";
import type { Graph, Link } from "./comfy/graph";

// チェックポイント(SDXL のアニメ系など)の専用ページで使う、高解像度の仕上げとタグの処理。

export const MAX_TAGS = 8;

/** 品質タグの既定(モデルの設定の「前に足す語句」が空のとき) */
export const DEFAULT_QUALITY = "masterpiece, best quality";

/**
 * 欄に書いたタグ(1行に1組。1行の中はカンマで区切れる)。
 * Danbooru からコピーした名前の _ は空白にし、名前のかっこは ComfyUI の強調の記号にならないようにする。
 * (タグ:1.2) のような強調を書いた行は、かっこをそのまま残す
 */
export function parseTagLines(text: string): { label: string; tag: string }[] {
  const out = new Map<string, string>();
  for (const line of text.split("\n")) {
    const label = line.replace(/_/g, " ").replace(/、/g, ",").trim().replace(/^,+|,+$/g, "").trim();
    if (!label) continue;
    out.set(label, /:\s*\d*\.?\d+\s*\)/.test(label) ? label : label.replace(/(?<!\\)([()])/g, "\\$1"));
  }
  return [...out].map(([label, tag]) => ({ label, tag }));
}

/** 品質タグ → 比べるタグ → 絵の内容 → 後ろに足す語句 の順につなぐ */
export const joinPrompt = (...parts: string[]) =>
  parts
    .map((p) => p.trim().replace(/,+$/, ""))
    .filter(Boolean)
    .join(", ");

export interface HiresSetting {
  scale: number;
  steps: number;
  /** 描き直しの強さ(0 は元のまま、1 は描き直し) */
  denoise: number;
}

export const HIRES_SCALES = [1.25, 1.5, 1.75, 2] as const;
export const DEFAULT_HIRES: HiresSetting = { scale: 1.5, steps: 20, denoise: 0.4 };

export const validHires = (h: HiresSetting) =>
  Number.isInteger(h.steps) && h.steps >= 1 && h.steps <= 100 && Number.isFinite(h.denoise) && h.denoise >= 0.05 && h.denoise <= 1;

/** 仕上げの大きさ(VAE に合わせて 8 の倍数) */
export const hiresSize = ([w, h]: [number, number], scale: number): [number, number] => [Math.round((w * scale) / 8) * 8, Math.round((h * scale) / 8) * 8];

export interface CheckpointRequest {
  profile: ModelProfile;
  files: ResolvedFiles;
  prompt: string;
  negative: string;
  seed: number;
  width: number;
  height: number;
  batch: number;
  sp: Sampling;
  hires?: HiresSetting;
}

/**
 * チェックポイントで描くワークフロー(比較の画面と同じ構成)。画像は image に出る。
 * hires があれば、描いた画像を広げて弱く描き直し、hires に出す。このとき image は、仕上げる前の画像そのまま
 */
export function checkpointGraph(r: CheckpointRequest): { graph: Graph; drawn: [number, number] } {
  const def = ENGINES.checkpoint;
  const drawn = def.drawSize(r.width, r.height, r.profile);
  const g: Graph = {};
  let image: Link = def.build(g, r.files, r, drawn, r.sp);
  g.latent.inputs.batch_size = Math.min(10, Math.max(1, Math.floor(r.batch)));
  const samplers = ["sampler"];
  if (r.hires) {
    const vae = g.decode.inputs.vae;
    const [w, h] = hiresSize(drawn, r.hires.scale);
    // 潜在画像のまま広げると、弱い描き直しではぼやけるため、画像にしてから広げる
    g.enlarge = { class_type: "ImageScale", inputs: { image, upscale_method: "lanczos", width: w, height: h, crop: "disabled" } };
    g.encode = { class_type: "VAEEncode", inputs: { pixels: ["enlarge", 0], vae } };
    g.hiresSampler = {
      class_type: "KSampler",
      inputs: { ...g.sampler.inputs, latent_image: ["encode", 0], steps: r.hires.steps, denoise: r.hires.denoise },
    };
    g.hiresDecode = { class_type: "VAEDecode", inputs: { samples: ["hiresSampler", 0], vae } };
    g.hires = { class_type: "PreviewImage", inputs: { images: ["hiresDecode", 0] } };
    samplers.push("hiresSampler");
  } else if (drawn[0] !== r.width || drawn[1] !== r.height) {
    const up = drawn[0] < r.width || drawn[1] < r.height;
    g.scale = { class_type: "ImageScale", inputs: { image, upscale_method: up ? "lanczos" : "area", width: r.width, height: r.height, crop: "center" } };
    image = ["scale", 0];
  }
  applyLoras(g, r.profile.loras, samplers, { source: ["ckpt", 1], nodes: ["positive", "negative"] });
  g.image = { class_type: "PreviewImage", inputs: { images: image } };
  return { graph: g, drawn };
}
