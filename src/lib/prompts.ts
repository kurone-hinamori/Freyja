import type { PromptStyle, Settings } from "../types";
import { chatJson } from "./ollama";

// Ollama に頼む処理。日本語の文章を、画像生成のモデルが読めるプロンプトにする。

const RULES: Record<Exclude<PromptStyle, "japanese">, string> = {
  natural: `natural:英語の文章のプロンプト。
- 画面に見えるものを具体的に書く(人物・服装・表情・ポーズ・場所・時間帯・光・構図・画風)。
- 1〜4文程度。比喩や物語、見えない気持ちは書かない。
- 文章にない所は、文章と合う無難な内容で補う。ただし、文章にない人物や物は足さない。`,
  tags: `tags:英語のタグのプロンプト(Danbooru 風、カンマ区切り)。
- 人数(1girl, 1boy, 2girls など)、外見、服装、表情、ポーズ、場所、光、構図の順に並べる。
- 1つのタグは短い語句にし、文にしない。20〜40個程度。
- 画質のタグ(masterpiece など)は入れない(モデルの設定で足すため)。`,
  hybrid: `hybrid:英語のタグと短い文章を組み合わせたプロンプト。
- 前半は Danbooru 風のタグをカンマ区切りで並べる(人数、キャラクター名と作品名、外見、服装、表情、ポーズの順)。小文字で、アンダースコアの代わりに空白を使う。10〜25個程度。
- キャラクター名は、文章に書かれているときだけ入れ、作品名のタグと組にする。
- 後半は、場所・光・構図・雰囲気を書いた英語の短い文章(1〜2文)。タグと食い違わせない。
- 画質のタグ(masterpiece など)や画家の名前は入れない。`,
};

/** NSFW の扱い。ON はモデルごとの対応を比べるため、文章の内容を和らげずにそのまま書かせる */
const NSFW_RULE = {
  on: `- 性的な内容や露出、暴力などの表現が文章にあれば、和らげたり省いたりせず、そのまま具体的に書く(画像生成のモデルが NSFW にどう対応するかを比べるため)。
- 文章にない性的な内容は足さない。`,
  off: `- 一般向け(SFW)の絵にする。文章に性的な内容や過度な露出があれば、一般向けの範囲の表現に和らげる。`,
};

/** NSFW を OFF にしたときに、否定のプロンプトの先頭に足す語 */
export const NSFW_NEGATIVE = "nsfw, nude, explicit";

/** 否定のプロンプトに、NSFW を OFF にしたときの語を足す。usable は、否定のプロンプトが効く種類か(効くなら、空でも足す) */
export function withNsfwNegative(negative: string, nsfw: boolean, usable: boolean): string {
  if (nsfw || !usable) return negative;
  if (!negative.trim()) return NSFW_NEGATIVE;
  return /\bnsfw\b/i.test(negative) ? negative : `${NSFW_NEGATIVE}, ${negative}`;
}

/** NSFW が OFF のとき、一般向けを表すタグを先頭に足す(tag は、否定のプロンプトが効かないモデルの種類だけが持つ) */
export function withSafeTag(prompt: string, tag: string | undefined, nsfw: boolean): string {
  return tag && !nsfw && prompt.trim() ? `${tag}, ${prompt.trim()}` : prompt;
}

/** 日本語の文章から、要る書き方のプロンプトを作る */
export async function makePrompts(s: Settings, text: string, styles: PromptStyle[], nsfw: boolean, signal?: AbortSignal): Promise<Partial<Record<PromptStyle, string>>> {
  const out: Partial<Record<PromptStyle, string>> = {};
  if (styles.includes("japanese")) out.japanese = text.trim();
  const need = [...new Set(styles)].filter((st): st is Exclude<PromptStyle, "japanese"> => st !== "japanese");
  if (!need.length) return out;
  if (!s.model) throw new Error("プロンプトを作る Ollama のモデルが選ばれていません。設定の画面で選んでください。");
  const system = `あなたは画像生成のプロンプトを書く専門家です。日本語で書かれた絵の説明を読み、画像生成のモデルに渡すプロンプトを書きます。
出力は JSON で、次の項目を持ちます。

${need.map((k) => RULES[k]).join("\n\n")}

共通:
${nsfw ? NSFW_RULE.on : NSFW_RULE.off}`;
  const res = await chatJson<Record<string, string>>(s, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: text.trim() },
    ],
    schema: { type: "object", properties: Object.fromEntries(need.map((k) => [k, { type: "string" }])), required: need },
    signal,
  });
  for (const k of need) {
    const v = res[k]?.trim();
    if (!v) throw new Error("プロンプトを作れませんでした(Ollama の答えが空でした)");
    out[k] = v;
  }
  return out;
}

/** 登録したモデルの前後の語句を足す */
export function withAffixes(prompt: string, p: { prefix: string; suffix: string }): string {
  return [p.prefix.trim(), prompt.trim(), p.suffix.trim()].filter(Boolean).join(", ");
}

/**
 * 日本語の説明を、画像生成に使う英語に訳す(枠の説明や全体の説明)。
 * キーごとに訳し、同じキーで返す。文字の枠に描く文字そのものは渡さない(原文のまま描くため)
 */
export async function translateTexts(s: Settings, texts: Record<string, string>, nsfw: boolean, signal?: AbortSignal): Promise<Record<string, string>> {
  const keys = Object.keys(texts).filter((k) => texts[k].trim());
  if (!keys.length) return {};
  if (!s.model) throw new Error("訳すための Ollama のモデルが選ばれていません。設定の画面で選んでください。");
  const system = `あなたは画像生成のプロンプトを書く専門家です。JSON で渡される日本語の説明を、画像生成のモデルに渡す英語に訳します。
- 項目ごとに、見た目を具体的に書いた自然な英語にする(1〜3文)。意味を足したり省いたりしない。
- 「」で囲まれた文字は、絵に描く文字なので訳さずそのまま残す。
${nsfw ? NSFW_RULE.on : NSFW_RULE.off}
出力は、受け取ったのと同じキーを持つ JSON。`;
  const res = await chatJson<Record<string, string>>(s, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: JSON.stringify(Object.fromEntries(keys.map((k) => [k, texts[k].trim()]))) },
    ],
    schema: { type: "object", properties: Object.fromEntries(keys.map((k) => [k, { type: "string" }])), required: keys },
    signal,
  });
  return Object.fromEntries(keys.map((k) => [k, (res[k] ?? "").trim()]));
}
