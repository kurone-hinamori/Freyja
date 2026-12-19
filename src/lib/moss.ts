import type { Graph, Link } from "./comfy/graph";
import type { ResolvedFiles, Sampling } from "./comfy/engines";
import { ENGINES } from "./comfy/engines";
import { newId } from "./storage";

// MOSS-Image の専用ページの機能:プロンプトエンハンサー、枠(BBOX)によるレイアウト、Edit LoRA による画像編集。
// ワークフローは ComfyUI の公式テンプレート(image_moss_image_t2i / _t2i_bboxes / _edit)と同じ設定にする。

/** 公式テンプレートの、プロンプトアップサンプラー(エンハンサー)のシステムプロンプトを探すための先頭の文 */
export const UPSAMPLER_TEMPLATE = "image_moss_image_t2i";
export const UPSAMPLER_START = "You are a prompt engineer for an image generation model.";

/** 枠。位置は 0〜1000 の [上, 左, 下, 右](Notos の表紙と同じ) */
export interface LayoutBox {
  id: string;
  /** character: 人物、object: 物・背景の一部、text: 文字 */
  kind: "character" | "object" | "text";
  /** 文字の枠:描く文字(改行できる) */
  text?: string;
  /** 枠の中の説明(日本語) */
  captionJa: string;
  /** 英語(生成に使う) */
  caption: string;
  /** caption を訳したときの captionJa(日本語を直したかを見分ける) */
  captionFrom: string;
  bbox: [number, number, number, number];
}

export const newBox = (kind: LayoutBox["kind"]): LayoutBox => ({
  id: newId(),
  kind,
  text: kind === "text" ? "" : undefined,
  captionJa: kind === "text" ? "白い太い文字。黒い縁取り" : "",
  caption: kind === "text" ? "Bold white text with a dark outline" : "",
  captionFrom: kind === "text" ? "白い太い文字。黒い縁取り" : "",
  bbox: kind === "character" ? [330, 250, 990, 750] : kind === "text" ? [40, 100, 160, 900] : [350, 600, 550, 900],
});

/** 枠の英語が、日本語から訳し直されていない */
export const staleBox = (b: LayoutBox) => !!b.captionJa.trim() && b.captionJa !== b.captionFrom;

/** 中身のある枠だけ使う */
export const validBox = (b: LayoutBox) => (b.kind === "text" ? !!b.text?.trim() : !!b.caption.trim());

const trimDot = (t: string) => t.trim().replace(/[.。]+$/, "");

/**
 * 枠の位置を言葉にする(Notos と同じ)。小さい枠は位置だけでは守られず、
 * 右下に置いた文字が別の場所に描かれたが、説明に「右下」と書くと守られた
 */
export function placeOf([y0, x0, y1, x1]: LayoutBox["bbox"]): string {
  const third = (a: number, b: number, words: [string, string, string]) => {
    const c = (a + b) / 2;
    return c < 333 ? words[0] : c > 667 ? words[2] : words[1];
  };
  const v = third(y0, y1, ["top", "middle", "bottom"]);
  const h = third(x0, x1, ["left", "center", "right"]);
  if (v === "middle" && h === "center") return "placed in the center of the image";
  if (v === "middle") return `placed on the ${h} side of the image`;
  if (h === "center") return `placed at the ${v} center of the image`;
  return `placed at the ${v} ${h} corner of the image`;
}

/** 0〜1000 の [上, 左, 下, 右] を、画像の中心を原点にした画素に直す(ComfyUI の MOSS-Image Layout Prompt と同じ) */
export function pixelBox([y0, x0, y1, x1]: LayoutBox["bbox"], width: number, height: number): number[] {
  const at = (v: number, size: number, round: (n: number) => number) => round(Math.round(((v * size) / 1000) * 1e9) / 1e9) - Math.floor(size / 2);
  return [at(y0, height, Math.floor), at(x0, width, Math.floor), at(y1, height, Math.ceil), at(x1, width, Math.ceil)];
}

/** MOSS-Image のレイアウトのプロンプト(MOSS-Image Layout Prompt と同じ JSON)。width・height は実際に描く大きさ */
export function layoutPrompt(summary: string, boxes: LayoutBox[], width: number, height: number): string {
  const used = boxes.filter(validBox);
  const hasText = used.some((b) => b.kind === "text");
  const caption = [summary.trim(), hasText ? "No other text than the text boxes." : ""].filter(Boolean).join("\n");
  if (!used.length) return caption;
  const items = used.map((b) => {
    const bbox = pixelBox(b.bbox, width, height);
    if (b.kind === "text") return { label: "text", caption: `${trimDot(b.caption) || "Text"}, ${placeOf(b.bbox)}.`, text: b.text ?? "", bbox };
    return { label: b.kind, caption: `${trimDot(b.caption)}, ${placeOf(b.bbox)}.`, bbox };
  });
  return JSON.stringify({ summary: { caption }, items, bbox_coord_space: "abs_centralized", bbox_format: "yxyx" });
}

// ---------------------------------------------------------------- ワークフロー

export interface MossCommon {
  files: ResolvedFiles;
  sp: Sampling;
  seed: number;
  /** 仕上がりの大きさ */
  width: number;
  height: number;
  negative: string;
  /** 一度に描く枚数(ComfyUI のバッチサイズ。省略は1) */
  batch?: number;
}

const batchOf = (c: { batch?: number }) => Math.min(10, Math.max(1, Math.floor(c.batch ?? 1)));

/** MOSS-Image で実際に描く大きさ(約2MPまで) */
export const mossDrawSize = (w: number, h: number) => ENGINES.moss.drawSize(w, h, {} as never);

function loaders(g: Graph, f: ResolvedFiles) {
  g.unet = { class_type: "UNETLoader", inputs: { unet_name: f.unet, weight_dtype: "default" } };
  g.clip = { class_type: "CLIPLoader", inputs: { clip_name: f.clip, type: "moss_image", device: "default" } };
  g.vae = { class_type: "VAELoader", inputs: { vae_name: f.vae } };
}

/** 公式テンプレートと同じ設定で、MOSS-Image のテキストエンコーダー(Qwen3.5)にプロンプトを書き直させる。書き直した文は `${id}Text` に出る */
function enhancerNodes(g: Graph, id: string, prompt: string, system: string, seed: number): Link {
  g[id] = {
    class_type: "TextGenerateV2",
    inputs: {
      clip: ["clip", 0],
      prompt,
      system_prompt: system,
      max_length: 4096,
      sampling_mode: "on",
      "sampling_mode.temperature": 0.7,
      "sampling_mode.top_k": 64,
      "sampling_mode.top_p": 0.95,
      "sampling_mode.min_p": 0.05,
      "sampling_mode.repetition_penalty": 1,
      "sampling_mode.presence_penalty": 0,
      "sampling_mode.seed": seed,
      thinking: false,
      use_default_template: true,
      mtp: "auto",
    },
  };
  g[`${id}Text`] = { class_type: "PreviewAny", inputs: { source: [id, 0] } };
  return [id, 0];
}

/** 文から1枚描く枝。画像は `${id}Image` に出る */
function drawBranch(g: Graph, id: string, prompt: string | Link, c: MossCommon) {
  const [dw, dh] = mossDrawSize(c.width, c.height);
  if (!g.negative) g.negative = { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: c.negative } };
  if (!g.latent) g.latent = { class_type: "EmptyFlux2LatentImage", inputs: { width: dw, height: dh, batch_size: batchOf(c) } };
  g[`${id}Pos`] = { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: prompt } };
  g[`${id}Sampler`] = {
    class_type: "KSampler",
    inputs: {
      model: ["unet", 0],
      seed: c.seed,
      steps: c.sp.steps,
      cfg: c.sp.cfg,
      sampler_name: c.sp.sampler,
      scheduler: c.sp.scheduler,
      positive: [`${id}Pos`, 0],
      negative: ["negative", 0],
      latent_image: ["latent", 0],
      denoise: 1,
    },
  };
  g[`${id}Decode`] = { class_type: "VAEDecode", inputs: { samples: [`${id}Sampler`, 0], vae: ["vae", 0] } };
  let image: Link = [`${id}Decode`, 0];
  if (dw !== c.width || dh !== c.height) {
    const up = dw < c.width || dh < c.height;
    g[`${id}Scale`] = { class_type: "ImageScale", inputs: { image, upscale_method: up ? "lanczos" : "area", width: c.width, height: c.height, crop: "center" } };
    image = [`${id}Scale`, 0];
  }
  g[`${id}Image`] = { class_type: "PreviewImage", inputs: { images: image } };
}

/** エンハンサーのあり・なしを、同じ seed で描く(compare が false なら、ありだけ) */
export function enhancerGraph(c: MossCommon, prompt: string, system: string, compare: boolean): Graph {
  const g: Graph = {};
  loaders(g, c.files);
  drawBranch(g, "enh", enhancerNodes(g, "upsampler", prompt, system, c.seed), c);
  if (compare) drawBranch(g, "plain", prompt, c);
  return g;
}

/** エンハンサーで文を書き直すだけ(レイアウトの全体の説明を詳しくするため。テンプレートの注意のとおり、枠はエンハンサーに通さない) */
export function enhanceOnlyGraph(files: ResolvedFiles, prompt: string, system: string, seed: number): Graph {
  const g: Graph = {};
  g.clip = { class_type: "CLIPLoader", inputs: { clip_name: files.clip, type: "moss_image", device: "default" } };
  enhancerNodes(g, "upsampler", prompt, system, seed);
  return g;
}

/** 枠のあり・なしを、同じ seed で描く(compare が false なら、ありだけ) */
export function layoutGraph(c: MossCommon, summary: string, boxes: LayoutBox[], compare: boolean): { g: Graph; prompt: string } {
  const [dw, dh] = mossDrawSize(c.width, c.height);
  const prompt = layoutPrompt(summary, boxes, dw, dh);
  const g: Graph = {};
  loaders(g, c.files);
  drawBranch(g, "layout", prompt, c);
  if (compare) drawBranch(g, "plain", summary, c);
  return { g, prompt };
}

/** Edit LoRA で描く大きさ(参照画像と同じ約1MP。公式テンプレートと同じ) */
export function editSize(w: number, h: number): [number, number] {
  const k = Math.sqrt(1_048_576 / (w * h));
  const round = (v: number) => Math.max(16, Math.round((v * k) / 16) * 16);
  return [round(w), round(h)];
}

/** Edit LoRA で画像を直す(公式テンプレート image_moss_image_edit と同じ:30ステップ、CFG 4、euler / normal、SLG 22) */
export function editGraph(c: Omit<MossCommon, "sp" | "width" | "height">, image: string, size: [number, number], instruction: string, lora: string): Graph {
  const g: Graph = {};
  loaders(g, c.files);
  g.lora = { class_type: "LoraLoaderModelOnly", inputs: { model: ["unet", 0], lora_name: lora, strength_model: 1 } };
  g.slg = { class_type: "SkipLayerGuidanceDiTSimple", inputs: { model: ["lora", 0], double_layers: "", single_layers: "22", start_percent: 0, end_percent: 1 } };
  g.src = { class_type: "LoadImage", inputs: { image } };
  g.srcScaled = { class_type: "ImageScaleToTotalPixels", inputs: { image: ["src", 0], upscale_method: "lanczos", megapixels: 1, resolution_steps: 16 } };
  const encode = (text: string) => ({
    class_type: "TextEncodeMOSSImageEdit",
    inputs: { clip: ["clip", 0], prompt: text, edit_format: "Moss-Image-Edit", image_strength: 1, vae: ["vae", 0], "images.image_0": ["srcScaled", 0] },
  });
  g.positive = encode(instruction);
  g.negative = encode(c.negative);
  g.latent = { class_type: "EmptyFlux2LatentImage", inputs: { width: size[0], height: size[1], batch_size: batchOf(c) } };
  g.sampler = {
    class_type: "KSampler",
    inputs: { model: ["slg", 0], seed: c.seed, steps: 30, cfg: 4, sampler_name: "euler", scheduler: "normal", positive: ["positive", 0], negative: ["negative", 0], latent_image: ["latent", 0], denoise: 1 },
  };
  g.decode = { class_type: "VAEDecode", inputs: { samples: ["sampler", 0], vae: ["vae", 0] } };
  g.editImage = { class_type: "PreviewImage", inputs: { images: ["decode", 0] } };
  return g;
}
