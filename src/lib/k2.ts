import type { ModelProfile } from "../types";
import { applyLoras, engineOf, type ResolvedFiles, type Sampling } from "./comfy/engines";
import type { Graph, Link } from "./comfy/graph";
import { withAffixes } from "./prompts";

// Krea 2 Turbo と、その派生形の ASTX K2-AniLume の専用ページの機能:公式のプロンプト拡張(エンハンサー)と、参照画像。

/** Krea 2 の公式テンプレートと、その中のエンハンサーの指示の先頭の文 */
export const K2_TEMPLATE = "image_krea2_turbo_t2i_int8";
export const K2_SYSTEM_START = "You are an expert prompt engineer for text-to-image models.";

/** テンプレートの指示の末尾。この後ろに、書いた文が続く */
const USER_INPUT = "User's Input:";
/** NSFW が OFF のときに指示へ足す文(このモデルは否定のプロンプトが効かないため、書き直す文を一般向けにする) */
const SAFE_RULE = "**General Audience:** Keep the image suitable for a general audience. If the request contains sexual content or excessive exposure, soften it to a fully clothed, non-sexual scene.";

/** エンハンサーに渡す文。公式テンプレートと同じく、指示の後ろに書いた文をつなぐ */
export function enhancerPrompt(system: string, text: string, nsfw: boolean): string {
  if (nsfw) return system + text;
  const at = system.lastIndexOf(USER_INPUT);
  return at < 0 ? `${system}\n${SAFE_RULE}\n\n${text}` : `${system.slice(0, at)}${SAFE_RULE}\n\n${system.slice(at)}${text}`;
}

/** エンハンサーに書き直させる文。前の語句(画風)は書き直しに生かすため付け、後ろの語句は二重に付かないよう、最終の文にだけ付ける */
export const enhancerText = (text: string, p: Pick<ModelProfile, "prefix">) => withK2Affixes(text, { prefix: p.prefix, suffix: "" });

/** 実際に描く大きさ(約1〜4MP) */
export const k2DrawSize = (r: Pick<K2Request, "profile" | "width" | "height">) => engineOf(r.profile.engine).drawSize(r.width, r.height, r.profile);

let slot = Math.random() < 0.5 ? 0 : 1;
/**
 * 参照画像を ComfyUI に送るときの名前。サーバーにファイルが増え続けないよう、決まった名前(2通り × 拡張子3種類)を使い回す。
 * 中断した直後の生成が、前の処理の読んでいる画像を上書きしないよう、2つの名前を交互に使う
 */
export function referenceName(fileName: string): string {
  const ext = (/\.(png|jpe?g|webp)$/i.exec(fileName)?.[1] ?? "png").toLowerCase().replace("jpeg", "jpg");
  slot = 1 - slot;
  return `k2_reference_${slot + 1}.${ext}`;
}

/** 書き直した文に、モデルの設定の前後の語句を足す。前の語句で始まっていれば、重ねない */
export function withK2Affixes(text: string, p: Pick<ModelProfile, "prefix" | "suffix">): string {
  const prefix = p.prefix.trim();
  const has = !!prefix && text.trim().toLowerCase().startsWith(prefix.toLowerCase());
  return withAffixes(text, { prefix: has ? "" : prefix, suffix: p.suffix });
}

const clipLoader = (f: ResolvedFiles) => ({ class_type: "CLIPLoader", inputs: { clip_name: f.clip, type: "krea2", device: "default" } });

/** テキストエンコーダー(Qwen3-VL)に、文を書き直させる。設定は公式テンプレートと同じ。書き直した文は enhancedText に出る */
export function k2EnhanceGraph(files: ResolvedFiles, prompt: string, seed: number): Graph {
  return {
    clip: clipLoader(files),
    enhanced: {
      class_type: "TextGenerateV2",
      inputs: {
        clip: ["clip", 0],
        prompt,
        max_length: 512,
        sampling_mode: "on",
        "sampling_mode.temperature": 0.7,
        "sampling_mode.top_k": 64,
        "sampling_mode.top_p": 0.95,
        "sampling_mode.min_p": 0.05,
        "sampling_mode.repetition_penalty": 1.05,
        "sampling_mode.presence_penalty": 0,
        "sampling_mode.seed": seed,
        thinking: false,
        use_default_template: true,
        mtp: "auto",
      },
    },
    enhancedText: { class_type: "PreviewAny", inputs: { source: ["enhanced", 0] } },
  };
}

export interface K2Variant {
  id: string;
  prompt: string;
  /** 参照画像を使うか */
  reference: boolean;
}

export interface K2Request {
  profile: ModelProfile;
  files: ResolvedFiles;
  sp: Sampling;
  seed: number;
  width: number;
  height: number;
  batch: number;
  /** ComfyUI に送った参照画像の名前 */
  reference?: string;
}

/**
 * 同じ seed・同じ大きさで、組ごとに描く(描き方は比較の画面と同じ)。画像は `${id}Image` に出る。
 * 参照画像は、テキストエンコーダーに文と一緒に見せる。公式の画風参照(image_krea2_turbo_int8_image_style_reference)は、
 * VAE に通した参照画像も渡すが、専用の LoRA なしでそうすると格子状に崩れたため、文と一緒に見せるだけにする
 */
export function k2Graph(r: K2Request, variants: K2Variant[]): Graph {
  const def = engineOf(r.profile.engine);
  const [w, h] = k2DrawSize(r);
  const g: Graph = {};
  for (const v of variants) {
    // 1組ずつ比較の画面と同じ形で作り、モデルの読み込みと空の画像は共通にする
    const one: Graph = {};
    def.build(one, r.files, { prompt: v.prompt, negative: "", width: r.width, height: r.height, seed: r.seed }, [w, h], r.sp);
    Object.assign(g, { unet: one.unet, clip: one.clip, vae: one.vae, latent: one.latent });
    g.latent.inputs.batch_size = Math.min(10, Math.max(1, Math.floor(r.batch)));
    const id = (name: string) => `${v.id}${name}`;
    if (v.reference && r.reference) {
      g.reference = { class_type: "LoadImage", inputs: { image: r.reference } };
      g[id("Positive")] = { class_type: "TextEncodeQwenImageEditPlus", inputs: { clip: ["clip", 0], prompt: v.prompt, image1: ["reference", 0] } };
    } else g[id("Positive")] = one.positive;
    g[id("Negative")] = { class_type: "ConditioningZeroOut", inputs: { conditioning: [id("Positive"), 0] } };
    g[id("Sampler")] = { ...one.sampler, inputs: { ...one.sampler.inputs, positive: [id("Positive"), 0], negative: [id("Negative"), 0] } };
    g[id("Decode")] = { ...one.decode, inputs: { ...one.decode.inputs, samples: [id("Sampler"), 0] } };
    let image: Link = [id("Decode"), 0];
    if (w !== r.width || h !== r.height) {
      const up = w < r.width || h < r.height;
      g[id("Scale")] = { class_type: "ImageScale", inputs: { image, upscale_method: up ? "lanczos" : "area", width: r.width, height: r.height, crop: "center" } };
      image = [id("Scale"), 0];
    }
    g[id("Image")] = { class_type: "PreviewImage", inputs: { images: image } };
  }
  applyLoras(g, r.profile.loras, variants.map((v) => `${v.id}Sampler`));
  return g;
}
