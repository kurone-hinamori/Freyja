import type { LoraUse, ModelProfile } from "../types";
import { applyLoras, engineOf, type ResolvedFiles, type Sampling } from "./comfy/engines";
import type { Graph, Link } from "./comfy/graph";

// Anima-Gem-2.9B・3.8B の専用ページで使う、Turbo LoRA(2.9B だけ)と画家タグの処理。

/** Turbo LoRA のファイル名の先頭と、ないときに示すファイル */
export const TURBO_PREFIX = "Anima-Gem-2.9B-Turbo-LoRA";
export const TURBO_NEED = "Anima-Gem-2.9B-Turbo-LoRA.safetensors(models/loras)";

/** Turbo LoRA のステップ数(モデルカードの推奨:6。4 は速さ優先、8 は細部優先) */
export const TURBO_STEPS = [4, 6, 8] as const;

/** Turbo LoRA の設定(モデルカードの推奨値。CFG は LoRA に織り込まれているため 1) */
export const turboSampling = (steps: number): Sampling => ({ steps, cfg: 1, sampler: "euler", scheduler: "simple" });

/** Turbo LoRA が合うモデルか。2.9B 用なので、層の数が違う 2B・3.8B には使えない(ファイルが自動なら Anima-Gem-2.9B) */
export const fitsTurbo = (p: Pick<ModelProfile, "engine" | "files">) => p.engine === "anima" && (!p.files.unet || /2[._-]?9b/i.test(p.files.unet));

export const isTurbo = (l: LoraUse) => l.name.startsWith(TURBO_PREFIX);

export const MAX_ARTISTS = 8;

/** 欄に書いた画家(1行に1人)をタグにする。@ は足りなければ付け、重なりは除く */
export function parseArtists(text: string): string[] {
  const tags = text
    .split(/[\n,、]/)
    .map((l) => l.trim().replace(/^[@＠]\s*/, "").trim())
    .filter(Boolean)
    .map((name) => `@${name}`);
  return [...new Set(tags)];
}

/** 画家タグをプロンプトの先頭に足す。名前のかっこは、ComfyUI の強調の記号にならないようにする */
export function withArtist(prompt: string, artist: string): string {
  return artist ? `${artist.replace(/(?<!\\)([()])/g, "\\$1")}, ${prompt}` : prompt;
}

export interface AnimaRequest {
  profile: ModelProfile;
  files: ResolvedFiles;
  prompt: string;
  negative: string;
  seed: number;
  width: number;
  height: number;
  batch: number;
  sp: Sampling;
  loras: LoraUse[];
}

/** 1つの条件で描くワークフロー(比較の画面と同じ構成に、枚数と LoRA を足す)。画像は image に出る */
export function animaGraph(r: AnimaRequest): Graph {
  const def = engineOf(r.profile.engine);
  const [w, h] = def.drawSize(r.width, r.height, r.profile);
  const g: Graph = {};
  let image: Link = def.build(g, r.files, r, [w, h], r.sp);
  g.latent.inputs.batch_size = Math.min(10, Math.max(1, Math.floor(r.batch)));
  applyLoras(g, r.loras, ["sampler"]);
  if (w !== r.width || h !== r.height) {
    const up = w < r.width || h < r.height;
    g.scale = { class_type: "ImageScale", inputs: { image, upscale_method: up ? "lanczos" : "area", width: r.width, height: r.height, crop: "center" } };
    image = ["scale", 0];
  }
  g.image = { class_type: "PreviewImage", inputs: { images: image } };
  return g;
}
