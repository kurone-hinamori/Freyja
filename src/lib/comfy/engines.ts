import type { EngineKind, LoraUse, ModelFiles, ModelProfile, PromptStyle, SamplingParams } from "../../types";
import type { Graph, Link } from "./graph";

// 画像生成のモデルの種類。種類を増やすときは、EngineDef を1つ作って ENGINES に足す。

export type FileKind = keyof Required<ModelFiles>;

export const FILE_LABEL: Record<FileKind, string> = {
  unet: "拡散モデル(diffusion_models)",
  clip: "テキストエンコーダー(text_encoders)",
  clip2: "2つ目のテキストエンコーダー(text_encoders)",
  vae: "VAE(vae)",
  ckpt: "チェックポイント(checkpoints)",
};

/** ComfyUI のどのノードの、どの入力から一覧を取るか */
export const FILE_SOURCE: Record<FileKind, [string, string]> = {
  unet: ["UNETLoader", "unet_name"],
  clip: ["CLIPLoader", "clip_name"],
  clip2: ["CLIPLoader", "clip_name"],
  vae: ["VAELoader", "vae_name"],
  ckpt: ["CheckpointLoaderSimple", "ckpt_name"],
};

/** 生成に使うファイル(自動で選んだものも含め、決まったもの) */
export type ResolvedFiles = Partial<Record<FileKind, string>>;

/** ComfyUI に送る内容 */
export interface ImageRequest {
  prompt: string;
  negative: string;
  /** 仕上がりの大きさ */
  width: number;
  height: number;
  seed: number;
}

export type Sampling = Required<SamplingParams>;

/** 設定できる範囲(ComfyUI の KSampler が受け付ける範囲より狭くしている) */
export const SAMPLING_LIMITS = { steps: { min: 1, max: 150 }, cfg: { min: 0, max: 30 } } as const;

export const validSteps = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= SAMPLING_LIMITS.steps.min && v <= SAMPLING_LIMITS.steps.max;
export const validCfg = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > SAMPLING_LIMITS.cfg.min && v <= SAMPLING_LIMITS.cfg.max;
const validName = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** 設定の値で既定値を上書きする。おかしい値・空の項目は既定値のまま */
export function resolveSampling(base: Sampling, own: SamplingParams | undefined): Sampling {
  return {
    steps: validSteps(own?.steps) ? own.steps : base.steps,
    cfg: validCfg(own?.cfg) ? own.cfg : base.cfg,
    sampler: validName(own?.sampler) ? own.sampler : base.sampler,
    scheduler: validName(own?.scheduler) ? own.scheduler : base.scheduler,
  };
}

export const DEFAULT_NEGATIVE = "worst quality, low quality, bad anatomy, extra fingers, watermark, signature, jpeg artifact";

export const PROMPT_STYLE_LABEL: Record<PromptStyle, string> = {
  natural: "英語の文章",
  tags: "英語のタグ(カンマ区切り)",
  hybrid: "英語のタグ+短い文章",
  japanese: "日本語のまま",
};

export interface EngineDef {
  id: EngineKind;
  label: string;
  /** 新しく登録するときの名前(省略は label) */
  defaultName?: string;
  /** 設定の画面に出す説明 */
  note: string;
  /**
   * 必要なファイルと、自動で選ぶときの名前の先頭(なければ自分で選ぶ)、見つからないときに示すファイル。
   * other は、設定が合わず絵が崩れるため、別の種類で使うファイル(names は、フォルダーを除いて小文字にした名前と比べる)
   */
  files: Partial<Record<FileKind, { prefixes: string[]; need: string; optional?: boolean; other?: { names: RegExp; label: string } }>>;
  /** ComfyUI 本体にない、必要なノードと、その入手先 */
  nodes?: { names: string[]; need: string };
  /** 否定のプロンプトが効くか */
  negative: boolean;
  /** 否定のプロンプトの既定(省略は DEFAULT_NEGATIVE) */
  defaultNegative?: string;
  /** 新しく登録するときの、プロンプトの前に足す語句 */
  defaultPrefix?: string;
  /** NSFW が OFF のとき、プロンプトの前(登録した語句の後)に足すタグ。否定のプロンプトが効かないモデルで使う */
  safeTag?: string;
  /** 新しく登録するときのプロンプトの書き方 */
  promptStyle: PromptStyle;
  /** ステップ数などを設定できるか(カスタムはワークフローのまま) */
  sampling?: Sampling;
  /** 実際に描く大きさ(仕上がりの大きさと違えば、最後に拡大・縮小する) */
  drawSize: (w: number, h: number, p: ModelProfile) => [number, number];
  /** 描く部分のワークフロー。描いた画像のノードを返す */
  build: (g: Graph, f: ResolvedFiles, r: ImageRequest, size: [number, number], sp: Sampling) => Link;
}

const round = (v: number, step: number) => Math.max(step, Math.round(v / step) * step);

/** 面積が mp メガピクセルになる大きさ(縦横比はそのまま) */
const toMegapixels = (w: number, h: number, mp: number, step: number): [number, number] => {
  const k = Math.sqrt((mp * 1_048_576) / (w * h));
  return [round(w * k, step), round(h * k, step)];
};

const ksampler = (model: Link, seed: number, sp: Sampling, latent: Link) => ({
  class_type: "KSampler",
  inputs: {
    model,
    seed,
    steps: sp.steps,
    cfg: sp.cfg,
    sampler_name: sp.sampler,
    scheduler: sp.scheduler,
    positive: ["positive", 0],
    negative: ["negative", 0],
    latent_image: latent,
    denoise: 1,
  },
});

/** 使う LoRA(名前があり、強さが 0 でないもの) */
export const activeLoras = (loras: LoraUse[] | undefined): LoraUse[] => (loras ?? []).filter((l) => l.name && Number.isFinite(l.strength) && l.strength !== 0);

/**
 * できたワークフローに LoRA を重ねる。samplers は LoRA をかけるノード(同じモデルにつながっているもの)。
 * clip を渡すと、テキストエンコーダーにもかける(チェックポイントのモデルの LoRA は両方を学習していることが多い)
 */
export function applyLoras(g: Graph, loras: LoraUse[] | undefined, samplers: string[], clip?: { source: Link; nodes: string[] }): void {
  const use = activeLoras(loras);
  if (!use.length || !samplers.length) return;
  let model = g[samplers[0]].inputs.model as Link;
  let text = clip?.source;
  use.forEach((l, i) => {
    const id = `lora${i + 1}`;
    g[id] = text
      ? { class_type: "LoraLoader", inputs: { model, clip: text, lora_name: l.name, strength_model: l.strength, strength_clip: l.strength } }
      : { class_type: "LoraLoaderModelOnly", inputs: { model, lora_name: l.name, strength_model: l.strength } };
    model = [id, 0];
    if (text) text = [id, 1];
  });
  for (const s of samplers) g[s].inputs.model = model;
  if (clip && text) for (const n of clip.nodes) g[n].inputs.clip = text;
}

/** MOSS-Image(公式テンプレートの MOSS-Image: Text to Image と同じ設定。Euros と同じ) */
const moss: EngineDef = {
  id: "moss",
  label: "MOSS-Image",
  note: "約2MPで描いて仕上がりの大きさにします。ネガティブプロンプトが効きます。",
  files: {
    unet: { prefixes: ["moss_image_sft", "moss_image_base"], need: "moss_image_base_int8_convrot.safetensors(models/diffusion_models)" },
    clip: { prefixes: ["qwen3.5_9b"], need: "qwen3.5_9b_w4a8_gptq.safetensors(models/text_encoders)" },
    vae: { prefixes: ["flux2-vae"], need: "flux2-vae_small.safetensors(models/vae)" },
  },
  negative: true,
  promptStyle: "natural",
  sampling: { steps: 25, cfg: 2.5, sampler: "er_sde", scheduler: "simple" },
  // 約2MPより大きいと崩れやすい
  drawSize: (w, h) => (w * h > 2_097_152 ? toMegapixels(w, h, 2, 16) : [round(w, 16), round(h, 16)]),
  build: (g, f, r, [w, h], sp) => {
    Object.assign(g, {
      unet: { class_type: "UNETLoader", inputs: { unet_name: f.unet, weight_dtype: "default" } },
      clip: { class_type: "CLIPLoader", inputs: { clip_name: f.clip, type: "moss_image", device: "default" } },
      vae: { class_type: "VAELoader", inputs: { vae_name: f.vae } },
      positive: { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: r.prompt } },
      negative: { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: r.negative } },
      latent: { class_type: "EmptyFlux2LatentImage", inputs: { width: w, height: h, batch_size: 1 } },
      sampler: ksampler(["unet", 0], r.seed, sp, ["latent", 0]),
      decode: { class_type: "VAEDecode", inputs: { samples: ["sampler", 0], vae: ["vae", 0] } },
    } satisfies Graph);
    return ["decode", 0];
  },
};

/** MiniMax-H3-Image(公式テンプレートと同じ:6ステップ、CFG 1、ネガティブなし。Euros と同じ) */
const minimaxH3: EngineDef = {
  id: "minimax_h3",
  label: "MiniMax-H3-Image",
  note: "約4MPで描いて仕上がりの大きさに縮めます(4MPより小さいと崩れるため)。ネガティブプロンプトは効きません。",
  files: {
    unet: { prefixes: ["minimax_h3_image"], need: "minimax_h3_image_pruned_int8_convrot.safetensors(models/diffusion_models)" },
    clip: { prefixes: ["qwen3vl_32b_minimax_h3"], need: "qwen3vl_32b_minimax_h3_int8_convrot.safetensors(models/text_encoders)" },
    vae: { prefixes: ["minimax_h3_image_vae"], need: "minimax_h3_image_vae_fp16.safetensors(models/vae)" },
  },
  negative: false,
  promptStyle: "natural",
  sampling: { steps: 6, cfg: 1, sampler: "euler", scheduler: "simple" },
  drawSize: (w, h) => {
    const [dw, dh] = toMegapixels(w, h, 4, 32);
    return [Math.max(1024, dw), Math.max(1024, dh)];
  },
  build: (g, f, r, [w, h], sp) => {
    Object.assign(g, {
      unet: { class_type: "UNETLoader", inputs: { unet_name: f.unet, weight_dtype: "default" } },
      clip: { class_type: "CLIPLoader", inputs: { clip_name: f.clip, type: "minimax", device: "default" } },
      vae: { class_type: "VAELoader", inputs: { vae_name: f.vae } },
      positive: { class_type: "MiniMaxH3ImageConditioning", inputs: { clip: ["clip", 0], vae: ["vae", 0], prompt: r.prompt, width: w, height: h } },
      negative: { class_type: "ConditioningZeroOut", inputs: { conditioning: ["positive", 0] } },
      sampler: ksampler(["unet", 0], r.seed, sp, ["positive", 1]),
      decode: { class_type: "VAEDecode", inputs: { samples: ["sampler", 0], vae: ["vae", 0] } },
    } satisfies Graph);
    return ["decode", 0];
  },
};

/** Anima と MOSS Anime Turbo の推奨の大きさは約1MP。近ければそのまま描き、離れていれば1MPで描いて拡大・縮小する */
const animaSize = (w: number, h: number): [number, number] => {
  const mp = (w * h) / 1_048_576;
  return mp >= 0.85 && mp <= 1.15 ? [round(w, 16), round(h, 16)] : toMegapixels(w, h, 1, 16);
};

/**
 * MOSS Anime Turbo AIO(MOSS-Image をアニメ調に追加学習し、Turbo を焼き込んだ派生形)。
 * 値はモデルカード(Langzaigg/moss_anime_turbo_aio の v2.0s)の推奨。CFG 1 なので否定のプロンプトは効かず、
 * 何も書かないと NSFW に寄りやすいため、NSFW が OFF のときは推奨どおり safe のタグを足す
 */
const mossAnime: EngineDef = {
  id: "moss_anime",
  label: "MOSS Anime Turbo AIO",
  note: "MOSS-Image をアニメ調にした派生形です。8ステップで描けます(4〜10)。約1MPで描いて仕上がりの大きさにします。CFG 1 のためネガティブプロンプトは効きません。NSFW に寄りやすいモデルなので、NSFW が OFF のときはプロンプトに safe を足します。",
  files: {
    unet: { prefixes: ["moss_anime_turbo_aio_v2.0s_int8", "moss_anime_turbo_aio_v2.0s", "moss_anime_turbo_aio"], need: "moss_anime_turbo_aio_v2.0s_int8_convrot_diffusion.safetensors(models/diffusion_models)" },
    clip: { prefixes: ["qwen3.5_9b", "mossImage_sft_txt"], need: "qwen3.5_9b_w4a8_gptq.safetensors(models/text_encoders)" },
    vae: { prefixes: ["flux2-vae"], need: "flux2-vae_small.safetensors(models/vae)" },
  },
  negative: false,
  defaultPrefix: "masterpiece, best quality",
  safeTag: "safe",
  promptStyle: "hybrid",
  sampling: { steps: 8, cfg: 1, sampler: "euler", scheduler: "simple" },
  drawSize: animaSize,
  build: moss.build,
};

/**
 * Anima(アニメ調)の 2B・2.9B と、その派生形。自動で選ぶのは Anima-Gem-2.9B。構成は ComfyUI の公式テンプレートの Anima Base v1 と同じで、
 * ステップ数などと否定のプロンプトはモデルカード(aivv73/Anima-Gem-2.9B の v3)の推奨値
 */
const anima: EngineDef = {
  id: "anima",
  label: "Anima(2B / 2.9B)",
  defaultName: "Anima",
  note: "アニメ調専用のモデルです。ファイルが「自動」なら Anima-Gem-2.9B を使い、既定のステップ数などもその推奨値です。Anima Base などの派生形は、拡散モデルを選んで、そのモデルの推奨値を入れてください。約1MPで描いて仕上がりの大きさにします。ネガティブプロンプトが効きます。非商用ライセンスです。",
  files: {
    unet: { prefixes: ["Anima-Gem-2.9B-v3.", "Anima-Gem-2.9B-v3", "Anima-Gem-2.9B-v"], need: "Anima-Gem-2.9B-v3.safetensors(models/diffusion_models)" },
    clip: { prefixes: ["qwen_3_06b"], need: "qwen_3_06b_base.safetensors(models/text_encoders)" },
    vae: { prefixes: ["qwen_image_vae"], need: "qwen_image_vae.safetensors(models/vae)" },
  },
  negative: true,
  defaultNegative:
    "worst quality, low quality, blurry, jpeg artifacts, watermark, signature, text, 3d, cgi, 2.5d, semi-realistic, photorealistic, plastic skin, bad anatomy, bad hands, extra fingers, fused fingers, missing fingers, mutated hands, deformed eyes",
  promptStyle: "hybrid",
  sampling: { steps: 30, cfg: 4.5, sampler: "euler", scheduler: "sgm_uniform" },
  drawSize: animaSize,
  build: (g, f, r, [w, h], sp) => {
    Object.assign(g, {
      unet: { class_type: "UNETLoader", inputs: { unet_name: f.unet, weight_dtype: "default" } },
      clip: { class_type: "CLIPLoader", inputs: { clip_name: f.clip, type: "stable_diffusion", device: "default" } },
      vae: { class_type: "VAELoader", inputs: { vae_name: f.vae } },
      positive: { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: r.prompt } },
      negative: { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: r.negative } },
      latent: { class_type: "EmptyLatentImage", inputs: { width: w, height: h, batch_size: 1 } },
      sampler: ksampler(["unet", 0], r.seed, sp, ["latent", 0]),
      decode: { class_type: "VAEDecode", inputs: { samples: ["sampler", 0], vae: ["vae", 0] } },
    } satisfies Graph);
    return ["decode", 0];
  },
};

/**
 * Anima-Gem-3.8B(アニメ調)。テキストエンコーダーを2つ使い、追加ノード(comfyui-anima-3-8B)で読み込む。
 * 構成はモデルカード(aivv73/Anima-Gem-3.8B の v1)のワークフロー、ステップ数などと否定のプロンプトは推奨値
 */
const anima38: EngineDef = {
  id: "anima38",
  label: "Anima-Gem-3.8B",
  note: "アニメ調専用のモデルです。2.9B より層が多く、テキストエンコーダーを2つ使います。ComfyUI に追加ノード comfyui-anima-3-8B が必要です。約1MPで描いて仕上がりの大きさにします。ネガティブプロンプトが効きます。非商用ライセンスです。",
  files: {
    unet: { prefixes: ["Anima-Gem-3.8B-v1.", "Anima-Gem-3.8B-v"], need: "Anima-Gem-3.8B-v1.safetensors(models/diffusion_models)" },
    clip: { prefixes: ["qwen_3_06b"], need: "qwen_3_06b_base.safetensors(models/text_encoders)" },
    clip2: { prefixes: ["qwen35_4b"], need: "qwen35_4b.safetensors(models/text_encoders)" },
    vae: { prefixes: ["qwen_image_vae"], need: "qwen_image_vae.safetensors(models/vae)" },
  },
  nodes: { names: ["Anima38BV2Loader", "AnimaQwen35Loader", "Anima38BV2Prompt"], need: "comfyui-anima-3-8B(github.com/aivv73/comfyui-anima-3-8B)" },
  negative: true,
  defaultNegative: "worst quality, low quality, blurry, jpeg artifacts, watermark, signature, bad anatomy, bad hands, extra fingers, deformed eyes",
  promptStyle: "hybrid",
  sampling: { steps: 30, cfg: 5, sampler: "res_multistep", scheduler: "beta" },
  drawSize: animaSize,
  build: (g, f, r, [w, h], sp) => {
    Object.assign(g, {
      unet: { class_type: "Anima38BV2Loader", inputs: { model_name: f.unet } },
      clip: { class_type: "CLIPLoader", inputs: { clip_name: f.clip, type: "stable_diffusion", device: "default" } },
      clip2: { class_type: "AnimaQwen35Loader", inputs: { qwen35_model: f.clip2 } },
      vae: { class_type: "VAELoader", inputs: { vae_name: f.vae } },
      positive: { class_type: "Anima38BV2Prompt", inputs: { model: ["unet", 0], native_clip: ["clip", 0], qwen35_clip: ["clip2", 0], prompt: r.prompt } },
      negative: { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: r.negative } },
      latent: { class_type: "EmptyLatentImage", inputs: { width: w, height: h, batch_size: 1 } },
      sampler: ksampler(["unet", 0], r.seed, sp, ["latent", 0]),
      decode: { class_type: "VAEDecode", inputs: { samples: ["sampler", 0], vae: ["vae", 0] } },
    } satisfies Graph);
    return ["decode", 0];
  },
};

/**
 * Anima Delta Mix 3.8B Qwen 3.5(Anima 3.8B に、ほかのモデルの重みを層ごとに混ぜた派生形)。
 * 作者の追加ノードで、中央の24層に 4B のテキストエンコーダーを直接効かせる。
 * 構成とステップ数などは、モデルカード(Ajax21422/Anima-Delta-Mix-3.8B-Qwen3.5 の V6)のワークフローの値
 */
const animaDelta: EngineDef = {
  id: "anima_delta",
  label: "Anima Delta Mix 3.8B Qwen 3.5",
  defaultName: "Anima Delta Mix 3.8B",
  note: "アニメ調専用のモデルです。Anima 3.8B に複数のモデルを混ぜた派生形で、テキストエンコーダーを2つ使います。ComfyUI に追加ノード ComfyUI-Anima-Delta-Q35-V3・comfyui-qwen35-anima・comfyui-anima-3-8B が必要です。約1MPで描いて仕上がりの大きさにします。ネガティブプロンプトが効きます。非商用ライセンスです。",
  files: {
    unet: { prefixes: ["DeltaMix 3.8 1.1 V6.", "DeltaMix 3.8 1.1 V"], need: "DeltaMix 3.8 1.1 V6.safetensors(models/diffusion_models)" },
    clip: { prefixes: ["qwen_3_06b"], need: "qwen_3_06b_base.safetensors(models/text_encoders)" },
    clip2: { prefixes: ["qwen35_4b"], need: "qwen35_4b.safetensors(models/text_encoders)" },
    vae: { prefixes: ["qwen_image_vae"], need: "qwen_image_vae.safetensors(models/vae)" },
  },
  nodes: {
    names: ["AnimaQ35V3ClipLoader", "AnimaQ35V3Attach", "AnimaQ35V3Prompt", "LoadQwen35AnimaCLIP", "AnimaQwen35Loader"],
    need: "ComfyUI-Anima-Delta-Q35-V3(huggingface.co/Ajax21422/Anima-Delta-Mix-3.8B-Qwen3.5)、comfyui-qwen35-anima(github.com/GumGum10/comfyui-qwen35-anima)、comfyui-anima-3-8B(github.com/aivv73/comfyui-anima-3-8B)",
  },
  negative: true,
  defaultNegative: "bad fingers, bad hands, score_1, score_2, score_3, worst quality, lowres, bad quality, very displeasing, displeasing, jpeg artifacts, blurry, artist name, signature, watermark",
  promptStyle: "hybrid",
  sampling: { steps: 40, cfg: 5, sampler: "euler_ancestral", scheduler: "simple" },
  drawSize: animaSize,
  build: (g, f, r, [w, h], sp) => {
    const encode = (prompt: string) => ({
      class_type: "AnimaQ35V3Prompt",
      inputs: { model: ["attach", 0] as Link, native_clip: ["clip", 0] as Link, qwen35_clip: ["clip", 1] as Link, prompt },
    });
    Object.assign(g, {
      unet: { class_type: "UNETLoader", inputs: { unet_name: f.unet, weight_dtype: "default" } },
      clip: { class_type: "AnimaQ35V3ClipLoader", inputs: { qwen35_model: f.clip2, clip_format: "Native 0.6 + q4b strong", native_model: f.clip } },
      // connector は追加ノードに同梱のもの(strong では使わないが、入力は必須)
      attach: { class_type: "AnimaQ35V3Attach", inputs: { model: ["unet", 0], mode_clip: ["clip", 0], connector: "anima_connector_only.safetensors", sidecar_file: "", bridge_file: "", raw_emit: false } },
      vae: { class_type: "VAELoader", inputs: { vae_name: f.vae } },
      positive: encode(r.prompt),
      negative: encode(r.negative),
      latent: { class_type: "EmptyLatentImage", inputs: { width: w, height: h, batch_size: 1 } },
      sampler: ksampler(["attach", 0], r.seed, sp, ["latent", 0]),
      decode: { class_type: "VAEDecode", inputs: { samples: ["sampler", 0], vae: ["vae", 0] } },
    } satisfies Graph);
    return ["decode", 0];
  },
};

/** Krea 2 Turbo の大きさ。公式の範囲(約1〜4MP。正方形なら一辺 1024〜2048)に収める */
const krea2Size: EngineDef["drawSize"] = (w, h) => {
  const mp = (w * h) / 1_048_576;
  return mp < 0.85 ? toMegapixels(w, h, 1, 16) : mp > 4 ? toMegapixels(w, h, 4, 16) : [round(w, 16), round(h, 16)];
};

/** Krea 2 と派生形の構成。ComfyUI の公式テンプレート(image_krea2_turbo_t2i_int8)と同じ */
const krea2Build: EngineDef["build"] = (g, f, r, [w, h], sp) => {
  Object.assign(g, {
    unet: { class_type: "UNETLoader", inputs: { unet_name: f.unet, weight_dtype: "default" } },
    clip: { class_type: "CLIPLoader", inputs: { clip_name: f.clip, type: "krea2", device: "default" } },
    vae: { class_type: "VAELoader", inputs: { vae_name: f.vae } },
    positive: { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: r.prompt } },
    negative: { class_type: "ConditioningZeroOut", inputs: { conditioning: ["positive", 0] } },
    latent: { class_type: "EmptyLatentImage", inputs: { width: w, height: h, batch_size: 1 } },
    sampler: ksampler(["unet", 0], r.seed, sp, ["latent", 0]),
    decode: { class_type: "VAEDecode", inputs: { samples: ["sampler", 0], vae: ["vae", 0] } },
  } satisfies Graph);
  return ["decode", 0];
};

const KREA2_CLIP = { prefixes: ["qwen3vl_4b_fp8_scaled."], need: "qwen3vl_4b_fp8_scaled.safetensors(models/text_encoders)" };
const KREA2_VAE = { prefixes: ["qwen_image_vae"], need: "qwen_image_vae.safetensors(models/vae)" };
/**
 * 公式(Comfy-Org/Krea-2)のファイル名。形式だけが違うものはすべて含める。
 * 派生モデルは、名前に raw や turbo があっても合う設定が分からないので、含めない
 */
const krea2Official = (variant: "raw" | "turbo") => new RegExp(`^krea2_${variant}_(bf16|fp16|fp8|fp8_scaled|int8|int8_convrot|mxfp8|nvfp4)\\.safetensors$`);
const KREA2_LICENSE = "画像の商用利用は、関連会社を含む直近12か月の総売上が100万米ドル未満の場合に限られます(Krea 2 のライセンス)。";

/**
 * ASTX | K2-AniLume(Krea 2 Turbo を、アニメ寄りの画風に調整した派生形)。
 * 構成は ComfyUI の公式テンプレート(image_krea2_turbo_t2i_int8)と同じ。値はモデルページ(civitai.com/models/3098268)の推奨の
 * 8〜12ステップ・CFG 1〜1.5・Euler / Simple に合わせる。大きさは Krea 2 Turbo の公式の範囲(約1〜4MP。正方形なら一辺 1024〜2048)。
 * プロンプトは、元の Krea 2 の公式の案内が勧める文章にする。文章だけだと写真に近い絵になりやすいので、画風の語句を前に足す。
 * 品質タグは露出の多い絵に寄ることがあり、safe のタグは金庫(safe)が描かれることがあったため、どちらも足さない
 */
const k2AniLume: EngineDef = {
  id: "k2_anilume",
  label: "ASTX K2-AniLume",
  note: "Krea 2 Turbo をアニメ寄りの画風にした派生形です。8ステップで描けます(推奨は8〜12、CFG は1〜1.5。1.5 では荒れることがあります)。約1〜4MPの範囲で描いて仕上がりの大きさにします。ネガティブプロンプトは効きません。既定で前に「Anime illustration」を足します(不要なら「前に足す語句」から外せます)。画像の商用利用は、関連会社を含む直近12か月の総売上が100万米ドル未満の場合に限られます(元の Krea 2 のライセンス)。作者 ArtShumov の Civitai の設定では、画像の公開にクレジット表記が要ります(書き方と、公開せずに販売する場合の扱いは不明)。",
  files: {
    unet: { prefixes: ["ASTX_K2AniLume_attributed_int8_convrot."], need: "ASTX_K2AniLume_attributed_int8_convrot.safetensors(models/diffusion_models)" },
    clip: KREA2_CLIP,
    vae: KREA2_VAE,
  },
  negative: false,
  defaultPrefix: "Anime illustration",
  promptStyle: "natural",
  sampling: { steps: 8, cfg: 1, sampler: "euler", scheduler: "simple" },
  drawSize: krea2Size,
  build: krea2Build,
};

/**
 * Krea 2 Turbo(K2-AniLume の元の公式モデル)。値は公式テンプレートと同じ。
 * 自動で選ぶのは、K2-AniLume と同じ形式の INT8 だけ。NVFP4 などは設定で選ぶ
 */
const krea2Turbo: EngineDef = {
  id: "krea2_turbo",
  label: "Krea 2 Turbo",
  note: `ASTX K2-AniLume の元になった公式のモデルです。8ステップで描けます。約1〜4MPの範囲で描いて仕上がりの大きさにします。ネガティブプロンプトは効きません。「自動」では INT8 版を使います。NVFP4 版(krea2_turbo_nvfp4、RTX 50 シリーズ向け)は、拡散モデルで選んでください。GPU のメモリは少なく済みますが、RTX 5080 で試した範囲では INT8 版のほうが速く描けました。${KREA2_LICENSE}`,
  files: {
    unet: { prefixes: ["krea2_turbo_int8_convrot."], need: "krea2_turbo_int8_convrot.safetensors(models/diffusion_models)", other: { names: krea2Official("raw"), label: "Krea 2 RAW" } },
    clip: KREA2_CLIP,
    vae: KREA2_VAE,
  },
  negative: false,
  promptStyle: "natural",
  sampling: { steps: 8, cfg: 1, sampler: "euler", scheduler: "simple" },
  drawSize: krea2Size,
  build: krea2Build,
};

/**
 * Krea 2 RAW(ステップ数を短縮していない、元のモデル)。値は ComfyUI の公式の説明(docs.comfy.org の Krea 2)の 52ステップ・CFG 3.5、
 * 一辺 1024 まで。CFG が1を超えるので否定のプロンプトが効く(Krea のコードと同じく、既定は空)。
 * Krea のコードも CFG 3.5 だが式が違い、ComfyUI の 4.5 に当たる。ここでは ComfyUI の説明の値に合わせる
 */
const krea2Raw: EngineDef = {
  id: "krea2_raw",
  label: "Krea 2 RAW",
  note: `Krea 2 Turbo の元になった、短縮していない公式のモデルです。追加学習用で、Krea は描画には Turbo を勧めています。52ステップ・CFG 3.5 のため、Turbo よりかなり時間がかかります(RTX 5080 で、688×1024 を1枚描くのに約34秒)。長い辺を 1024 にして描き、仕上がりの大きさにします。ネガティブプロンプトが効きます(既定は空)。${KREA2_LICENSE}`,
  files: {
    unet: { prefixes: ["krea2_raw_int8_convrot."], need: "krea2_raw_int8_convrot.safetensors(models/diffusion_models)", other: { names: krea2Official("turbo"), label: "Krea 2 Turbo" } },
    clip: KREA2_CLIP,
    vae: KREA2_VAE,
  },
  negative: true,
  defaultNegative: "",
  promptStyle: "natural",
  sampling: { steps: 52, cfg: 3.5, sampler: "euler", scheduler: "simple" },
  drawSize: (w, h) => {
    const k = 1024 / Math.max(w, h);
    return [round(w * k, 16), round(h * k, 16)];
  },
  build: (g, f, r, size, sp) => {
    const image = krea2Build(g, f, r, size, sp);
    g.negative = { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: r.negative } };
    return image;
  },
};

/** チェックポイント1つで動くモデル(SD1.5・SDXL・Illustrious・Pony など) */
const checkpoint: EngineDef = {
  id: "checkpoint",
  label: "チェックポイント(SD1.5 / SDXL など)",
  defaultPrefix: "masterpiece, best quality",
  note: "checkpoints フォルダーのモデル1つで描きます。描く大きさ(メガピクセル)はモデルに合わせてください(SD1.5 は 0.25、SDXL 系は 1)。",
  files: {
    ckpt: { prefixes: [], need: "使うチェックポイント(models/checkpoints)" },
    vae: { prefixes: [], need: "", optional: true },
  },
  negative: true,
  promptStyle: "tags",
  sampling: { steps: 28, cfg: 6, sampler: "euler_ancestral", scheduler: "normal" },
  drawSize: (w, h, p) => toMegapixels(w, h, p.megapixels && p.megapixels > 0 ? p.megapixels : 1, 64),
  build: (g, f, r, [w, h], sp) => {
    Object.assign(g, {
      ckpt: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: f.ckpt } },
      positive: { class_type: "CLIPTextEncode", inputs: { clip: ["ckpt", 1], text: r.prompt } },
      negative: { class_type: "CLIPTextEncode", inputs: { clip: ["ckpt", 1], text: r.negative } },
      latent: { class_type: "EmptyLatentImage", inputs: { width: w, height: h, batch_size: 1 } },
      sampler: ksampler(["ckpt", 0], r.seed, sp, ["latent", 0]),
    } satisfies Graph);
    // VAE を選んでいなければ、チェックポイントに入っている VAE を使う
    if (f.vae) g.vae = { class_type: "VAELoader", inputs: { vae_name: f.vae } };
    g.decode = { class_type: "VAEDecode", inputs: { samples: ["sampler", 0], vae: f.vae ? ["vae", 0] : ["ckpt", 2] } };
    return ["decode", 0];
  },
};

/** ComfyUI で作ったワークフローをそのまま使う(custom.ts で組み立てる) */
const custom: EngineDef = {
  id: "custom",
  label: "カスタム(ワークフローを貼り付け)",
  note: "ComfyUI の「Export (API)」で書き出した JSON を貼り付けます。{{prompt}} {{negative}} {{seed}} {{width}} {{height}} を入れた所を、比較のたびに置き換えます。",
  files: {},
  negative: true,
  promptStyle: "natural",
  drawSize: (w, h) => [w, h],
  build: () => {
    throw new Error("カスタムのワークフローは custom.ts で組み立てます");
  },
};

export const ENGINES: Record<EngineKind, EngineDef> = { moss, moss_anime: mossAnime, minimax_h3: minimaxH3, anima, anima38, anima_delta: animaDelta, k2_anilume: k2AniLume, krea2_turbo: krea2Turbo, krea2_raw: krea2Raw, checkpoint, custom };

export const engineOf = (id: EngineKind | undefined): EngineDef => ENGINES[id ?? "moss"] ?? moss;

/** モデルの否定のプロンプト(空なら種類の既定)。効かないモデルでは空 */
export const negativeOf = (p: Pick<ModelProfile, "engine" | "negative">): string => {
  const def = engineOf(p.engine);
  return def.negative ? p.negative.trim() || (def.defaultNegative ?? DEFAULT_NEGATIVE) : "";
};

export const fileKindsOf = (def: EngineDef) => Object.keys(def.files) as FileKind[];
