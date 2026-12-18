import type { Graph } from "./graph";
import type { ImageRequest } from "./engines";

// カスタムのワークフロー。ComfyUI の「Export (API)」で書き出した JSON に、置き換える印を入れて使う。

export const PLACEHOLDERS = ["prompt", "negative", "seed", "width", "height"] as const;
type Key = (typeof PLACEHOLDERS)[number];

/** 数の印({{seed}} など)だけの文字列は、数に置き換える */
const NUMERIC: Key[] = ["seed", "width", "height"];

const OUTPUT_NODES = ["SaveImage", "PreviewImage"];

/** 貼り付けた JSON を読んで、足りない所を知らせる。問題がなければ空の配列 */
export function checkWorkflow(text: string | undefined): string[] {
  if (!text?.trim()) return ["ワークフローが貼り付けられていません"];
  let g: unknown;
  try {
    g = JSON.parse(text);
  } catch (e) {
    return [`JSON として読めません:${e instanceof Error ? e.message : String(e)}`];
  }
  if (!g || typeof g !== "object" || Array.isArray(g)) return ["ComfyUI の API 形式(ノードの番号ごとの JSON)ではありません"];
  const nodes = Object.values(g as Record<string, unknown>);
  if (!nodes.every((n) => n && typeof n === "object" && "class_type" in n && "inputs" in n)) {
    return ["ComfyUI の API 形式ではありません。ComfyUI のメニューの「Export (API)」で書き出してください"];
  }
  const problems: string[] = [];
  if (!text.includes("{{prompt}}")) problems.push("{{prompt}} がありません(プロンプトを入れるテキストの欄に {{prompt}} と書いてください)");
  if (!(nodes as Graph[string][]).some((n) => OUTPUT_NODES.includes(n.class_type))) problems.push("画像を出すノード(Save Image か Preview Image)がありません");
  return problems;
}

function replace(value: unknown, r: ImageRequest): unknown {
  if (typeof value === "string") {
    const only = /^\{\{(\w+)\}\}$/.exec(value.trim());
    if (only && NUMERIC.includes(only[1] as Key)) return r[only[1] as "seed" | "width" | "height"];
    return value.replace(/\{\{(\w+)\}\}/g, (all, k: string) => ((PLACEHOLDERS as readonly string[]).includes(k) ? String(r[k as Key]) : all));
  }
  if (Array.isArray(value)) return value.map((v) => replace(v, r));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v, r)]));
  return value;
}

/**
 * 印を置き換えたワークフローと、画像を受け取るノードの名前。
 * {{seed}} がなければ、KSampler などの seed を同じ seed にそろえる(比較の条件をそろえるため)。
 * Save Image は Preview Image にして、ComfyUI の output フォルダーを増やさない。
 */
export function customWorkflow(text: string, r: ImageRequest): { g: Graph; output: string } {
  const problems = checkWorkflow(text);
  if (problems.length) throw new Error(`カスタムのワークフロー:${problems.join("、")}`);
  const g = replace(JSON.parse(text), r) as Graph;
  if (!text.includes("{{seed}}")) {
    for (const n of Object.values(g)) {
      for (const key of ["seed", "noise_seed"]) if (typeof n.inputs[key] === "number") n.inputs[key] = r.seed;
    }
  }
  let output = "";
  for (const [id, n] of Object.entries(g)) {
    if (!OUTPUT_NODES.includes(n.class_type)) continue;
    g[id] = { class_type: "PreviewImage", inputs: { images: n.inputs.images } };
    output = id;
  }
  return { g, output };
}
