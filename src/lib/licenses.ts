import type { ModelProfile } from "../types";
import { activeLoras, autoFile, engineOf, fileKindsOf, type FileLists } from "./comfy";

// 生成した画像を何に使えるか。モデルの一覧にアイコンで出す。
//
// 載せるのは、配布元の条件を原文で確かめ、問題ないと言い切れるファイルだけ。次のものは載せない(=アイコンが出ない)。
// - 作者の説明とライセンスが食い違うもの、混ぜた元のモデルの条件が分からないもの
// - 条件つきのもの(使える国が限られる、公開するときに別の義務がある、など)
// 派生形は条件が違うことがあるので、前方一致ではなくファイル名の完全一致で見る。

/** kindle = 画像を入れた本を売る(商用)、pixiv = 無料で公開する */
export type Usage = "kindle" | "pixiv";

/** TERMS に載せたものの条件を確かめた日(アイコンの説明に出す)。載せていないものを別の日に確かめたときは、その項目に日付を書く */
export const LICENSE_CHECKED = "2026-12-27";

interface Terms {
  usages: Usage[];
  /** 根拠 */
  why: string;
}

const both: Usage[] = ["kindle", "pixiv"];

const APACHE: Terms = { usages: both, why: "Apache License 2.0(商用も可)" };
/** Anima のモデルカードに「生成した画像は商用に使ってよい」「画像の販売」が可と明記されている */
const ANIMA: Terms = { usages: both, why: "CircleStone Labs のライセンス(モデル自体は非商用、生成した画像は商用も可と明記)" };
/**
 * Civitai で画像の販売を許可していない _Luner_ のモデルか、それを混ぜたもの。
 * ライセンスの本文は画像の商用を認めていて食い違うため、無料の公開だけにする
 */
const ANIMA_LUNER: Terms = { usages: ["pixiv"], why: "CircleStone Labs のライセンス(画像の販売は、混ぜたモデルの作者の設定と食い違うため対象外)" };

const TERMS: Record<string, Terms> = {
  // MOSS-Image(Comfy-Org/MOSS-Image、toxicdog/MOSS-Image-SFT-Turbo-INT8-ConvRot)
  "moss_image_sft_int8_convrot.safetensors": APACHE,
  "moss_image_sft_bf16.safetensors": APACHE,
  "moss_image_base_int8_convrot.safetensors": APACHE,
  "moss_image_base_bf16.safetensors": APACHE,
  "moss_image_sft_turbo_int8_convrot.safetensors": APACHE,
  "qwen3.5_9b_w4a8_gptq.safetensors": APACHE,
  "flux2-vae_small.safetensors": APACHE,
  // Anima 公式(circlestone-labs/Anima)と、その int8 版(Bedovyy/Anima-INT8)
  "anima-base-v1.0.safetensors": ANIMA,
  "anima-base-v1.0-int8convrot.safetensors": ANIMA,
  "anima-aesthetic-v1.1-int8convrot.safetensors": ANIMA,
  "anima-turbo-v1.2-int8convrot.safetensors": ANIMA,
  "qwen_3_06b_base.safetensors": APACHE,
  "qwen35_4b.safetensors": APACHE,
  "qwen_image_vae.safetensors": APACHE,
  // Anima の派生形(aivv73/Anima-Gem-2.9B・3.8B、Ajax21422/Anima-Delta-Mix-3.8B-Qwen3.5)
  "Anima-Gem-2.9B-v3.safetensors": ANIMA_LUNER,
  "Anima-Gem-2.9B-v3-int8.safetensors": ANIMA_LUNER,
  "Anima-Gem-2.9B-Turbo-LoRA.safetensors": ANIMA,
  "Anima-Gem-3.8B-v1.safetensors": ANIMA_LUNER,
  "Anima-Gem-3.8B-v1-int8.safetensors": ANIMA_LUNER,
  "DeltaMix 3.8 1.1 V6.safetensors": ANIMA_LUNER,
  // 載せていないもの:
  // - moss_anime_turbo_aio(中に混ぜた追加学習の出どころが書かれておらず、作者も各自で確認するよう書いている)
  // - mossImage_sft_int8_turbo(Civitai で画像の販売が不許可。混ぜた Turbo LoRA の出どころも不明)
  // - NoobAI-XL(生成物の商用が禁止。公開するときもプロンプトなどの共有を求めている)
  // - WAI-Nsfw-Illustrious(混ぜた元のモデルが書かれていない)
  // - ASTX K2-AniLume(元の Krea 2 の Community License は、画像の商用を、関連会社を含む直近12か月の総売上が100万米ドル未満の
  //   場合だけ認める(2.3)。モデルを配備するときは、内容フィルターも求める(4.2)。作者の Civitai の設定では、画像の販売は可、
  //   クレジット表記なしの利用は不可で、Civitai の案内ではこの設定は画像の公開にもかかる。表記の書き方と、公開せずに販売する場合の
  //   扱いは不明。条件つきなので載せない。この項目を確かめた日は 2026-12-31)
  // - Krea 2 Turbo・Krea 2 RAW(Krea 2 Community License は、画像の商用を、関連会社を含む直近12か月の総売上が100万米ドル未満の
  //   場合だけ認める(2.3)。利用規定(Acceptable Use Policy)を守ることも条件(4.4)で、モデルを配備するときは内容フィルターも
  //   求める(4.2。個人が手元で使うことが配備に当たるかは不明)。画像へのクレジット表記を求める条文はない。
  //   条件つきなので載せない。この項目を確かめた日は 2026-12-31)
  // - MiniMax-H3-Image(EU・英国・韓国・米国では画像の利用や表示も不可)
};

export interface UsageGrant {
  usages: Usage[];
  why: string;
}

/**
 * そのモデルで描いた画像を使える用途。使うファイルと LoRA がすべて TERMS にあり、すべてが認めているものだけを返す。
 * 「自動」のファイルは ComfyUI の一覧がないと決まらないので、lists がなければ null
 */
export function usagesOf(p: ModelProfile, lists: FileLists | null): UsageGrant | null {
  const def = engineOf(p.engine);
  // カスタムは、ワークフローの中で使うファイルが分からない
  if (def.id === "custom") return null;
  const names: string[] = activeLoras(p.loras).map((l) => l.name);
  for (const k of fileKindsOf(def)) {
    const name = p.files[k] || (lists ? autoFile(p, k, lists[k]) : undefined);
    if (name) names.push(name);
    else if (!lists || !def.files[k]!.optional) return null;
  }
  const terms = names.map((n) => (Object.hasOwn(TERMS, n) ? TERMS[n] : undefined));
  if (!terms.length || terms.some((t) => !t)) return null;
  const usages = both.filter((u) => terms.every((t) => t!.usages.includes(u)));
  return usages.length ? { usages, why: [...new Set(terms.map((t) => t!.why))].join(" / ") } : null;
}
