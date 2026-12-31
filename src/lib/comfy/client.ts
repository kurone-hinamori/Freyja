import { fetch } from "@tauri-apps/plugin-http";
import type { ModelProfile, Settings } from "../../types";
import { type FileKind, type ImageRequest, type ResolvedFiles, activeLoras, applyLoras, ENGINES, engineOf, FILE_SOURCE, fileKindsOf, resolveSampling } from "./engines";
import { customWorkflow } from "./custom";
import type { Graph, Link } from "./graph";

type Url = Pick<Settings, "comfyUrl">;

const base = (s: Url) => s.comfyUrl.replace(/\/+$/, "");

/**
 * API の URL。/api を付けない呼び方は ComfyUI 0.50 から非推奨。
 * テンプレート(/templates/…)だけは API ではなく、/api を付けると見つからないので、base のまま読む
 */
const api = (s: Url) => `${base(s)}/api`;

/** ComfyUI は Origin ヘッダーを検査するので、ComfyUI 自身のオリジンを名乗る */
function headers(s: Url): Record<string, string> {
  try {
    return { "Content-Type": "application/json", Origin: new URL(base(s)).origin };
  } catch {
    return { "Content-Type": "application/json" };
  }
}

/** ComfyUI が更新中(サーバーの定期メンテナンス)。retryAfter 秒後にやり直す */
export class ComfyMaintenance extends Error {
  constructor(readonly retryAfter: number) {
    super("ComfyUI はメンテナンス中(更新中)です");
  }
}

/** ComfyUI につながらない(止まっているか、起動し直している間) */
export class ComfyOffline extends Error {}

/** 接続の確認に失敗したときの説明 */
export const connectError = (e: unknown): string =>
  e instanceof ComfyMaintenance
    ? `${e.message}。約${Math.ceil(e.retryAfter / 60)}分後に自動で確かめ直します。`
    : `ComfyUI に接続できません。ComfyUI が起動しているか確認してください。(${e instanceof Error ? e.message : String(e)})`;

/** ComfyUI への通信はすべてここを通す。メンテナンス中と、つながらないときを見分ける */
async function request(url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (e) {
    if (init.signal?.aborted) throw new DOMException("中断しました", "AbortError");
    throw new ComfyOffline(e instanceof Error ? e.message : String(e));
  }
  if (res.status !== 503) return res;
  const text = await res.text().catch(() => "");
  let body: { status?: unknown; retry_after?: unknown } | null = null;
  try {
    body = JSON.parse(text);
  } catch {
    // メンテナンスの返事ではない
  }
  if (body?.status !== "maintenance") return new Response(text, { status: 503 });
  const sec = Number(body.retry_after ?? res.headers.get("Retry-After"));
  throw new ComfyMaintenance(Number.isFinite(sec) && sec > 0 ? Math.min(3600, Math.max(5, Math.ceil(sec))) : 300);
}

async function getJson<T>(s: Url, path: string, signal?: AbortSignal, root = api(s)): Promise<T> {
  const res = await request(`${root}${path}`, { headers: headers(s), signal });
  if (!res.ok) throw new Error(`ComfyUI エラー ${res.status}`);
  return (await res.json()) as T;
}

const post = (s: Url, path: string, body: unknown) => request(`${api(s)}${path}`, { method: "POST", headers: headers(s), body: JSON.stringify(body) });

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/** つながらないとき、この間はやり直す(メンテナンスの前後に、10〜20秒ほど止まる) */
const OFFLINE_MS = 40_000;
const OFFLINE_STEP_MS = 3_000;

export interface Waiting {
  signal: AbortSignal;
  onProgress: (p: Progress) => void;
}

/** ComfyUI が使えるようになるまで待つ。メンテナンス中は言われた時間だけ待ち、つながらないままならエラーにする */
async function waitReady(s: Url, { signal, onProgress }: Waiting): Promise<void> {
  let offlineFrom = 0;
  for (;;) {
    if (signal.aborted) throw new DOMException("中断しました", "AbortError");
    try {
      await comfyStats(s, signal);
      return;
    } catch (e) {
      if (e instanceof ComfyMaintenance) {
        offlineFrom = 0;
        const until = Date.now() + e.retryAfter * 1000;
        for (let left = until - Date.now(); left > 0 && !signal.aborted; left = until - Date.now()) {
          onProgress({ phase: "maintenance", seconds: Math.ceil(left / 1000) });
          await sleep(Math.min(1000, left), signal);
        }
      } else if (e instanceof ComfyOffline) {
        offlineFrom ||= Date.now();
        if (Date.now() - offlineFrom >= OFFLINE_MS) throw e;
        onProgress({ phase: "offline" });
        await sleep(OFFLINE_STEP_MS, signal);
      } else throw e;
    }
  }
}

const isWaitable = (e: unknown) => e instanceof ComfyMaintenance || e instanceof ComfyOffline;

// ---------------------------------------------------------------- 接続とファイル

export interface ComfyStats {
  version: string;
  devices: { name: string; vram_total: number; vram_free: number }[];
}

/** 接続の確認。ComfyUI のバージョンと GPU を返す */
export async function comfyStats(s: Url, signal?: AbortSignal): Promise<ComfyStats> {
  const data = await getJson<{ system?: { comfyui_version?: string }; devices?: ComfyStats["devices"] }>(s, "/system_stats", signal);
  return { version: data.system?.comfyui_version ?? "不明", devices: data.devices ?? [] };
}

async function optionsOf(s: Url, node: string, input: string): Promise<string[]> {
  const info = await getJson<Record<string, { input: { required: Record<string, unknown[]> } }>>(s, `/object_info/${node}`);
  const spec = info[node]?.input.required[input] ?? [];
  if (Array.isArray(spec[0])) return spec[0] as string[];
  return ((spec[1] as { options?: string[] } | undefined)?.options ?? []) as string[];
}

/** nodes は、種類ごとに必要な追加ノードのうち、ComfyUI にあるもの */
export type FileLists = Record<FileKind | "lora" | "nodes", string[]>;

/** ComfyUI にあるモデルのファイルの一覧(ノードがなければ空)。wait を渡すと、メンテナンスが終わるまで待つ */
export async function comfyFileLists(s: Url, wait?: Waiting): Promise<FileLists> {
  const kinds = Object.keys(FILE_SOURCE) as FileKind[];
  // 1つも取れなければ、接続できていない
  await (wait ? waitReady(s, wait) : comfyStats(s));
  const extra = Object.values(ENGINES).flatMap((d) => d.nodes?.names ?? []);
  const [found, lora, ...lists] = await Promise.all([hasNodes(s, extra), comfyLoraList(s), ...kinds.map((k) => optionsOf(s, ...FILE_SOURCE[k]).catch(() => [] as string[]))]);
  return { ...Object.fromEntries(kinds.map((k, i) => [k, lists[i]])), lora, nodes: extra.filter((n) => found[n]) } as FileLists;
}

/** ComfyUI の KSampler で選べるサンプラーとスケジューラー */
export async function comfySamplerLists(s: Url): Promise<{ samplers: string[]; schedulers: string[] }> {
  const [samplers, schedulers] = await Promise.all([optionsOf(s, "KSampler", "sampler_name"), optionsOf(s, "KSampler", "scheduler")]);
  return { samplers, schedulers };
}

/** 「自動」で選ぶファイル */
export function autoFile(p: Pick<ModelProfile, "engine">, kind: FileKind, list: string[]): string | undefined {
  const spec = engineOf(p.engine).files[kind];
  return spec?.prefixes.map((pre) => list.find((m) => m.startsWith(pre))).find(Boolean);
}

/** モデルに必要なファイルを決める。足りないものや、別の種類で使うファイルがあれば、まとめてエラーにする */
export function resolveFiles(p: ModelProfile, lists: FileLists): ResolvedFiles {
  const def = engineOf(p.engine);
  const out: ResolvedFiles = {};
  const missing: string[] = [];
  const problems: string[] = [];
  for (const k of fileKindsOf(def)) {
    const spec = def.files[k]!;
    const own = p.files[k];
    if (own && spec.other?.names.test(own.split(/[\\/]/).pop()!.toLowerCase())) {
      problems.push(`「${p.name}」の ${own} は、ステップ数などの設定が違うため、種類「${spec.other.label}」で使ってください`);
      continue;
    }
    const found = own ? lists[k].find((m) => m === own) : autoFile(p, k, lists[k]);
    if (found) out[k] = found;
    else if (own) missing.push(`${own}(設定で選んだファイル)`);
    else if (!spec.optional) missing.push(spec.need);
  }
  if (def.id !== "custom") for (const l of activeLoras(p.loras)) if (!lists.lora.includes(l.name)) missing.push(`${l.name}(LoRA、models/loras)`);
  if (def.nodes?.names.some((n) => !lists.nodes.includes(n))) missing.push(`追加ノード ${def.nodes.need}`);
  if (missing.length) problems.push(`「${p.name}」に必要なものが見つかりません:${missing.join("、")}`);
  if (problems.length) throw new Error(problems.join("。"));
  return out;
}

// ---------------------------------------------------------------- ワークフロー

export interface BuiltWorkflow {
  workflow: Graph;
  /** 画像を受け取るノード */
  output: string;
  /** 結果に添える説明(描いた大きさ・ステップ数など) */
  detail: string;
}

const SAVE_NODE = "save";

/** 登録したモデルの設定で、ComfyUI の API 形式のワークフローを作る */
export function buildWorkflow(p: ModelProfile, files: ResolvedFiles, r: ImageRequest): BuiltWorkflow {
  const def = engineOf(p.engine);
  if (def.id === "custom") {
    const { g, output } = customWorkflow(p.workflow ?? "", r);
    return { workflow: g, output, detail: `${r.width}×${r.height} · ワークフローのまま` };
  }
  const sp = resolveSampling(def.sampling!, p.sampling);
  const size = def.drawSize(r.width, r.height, p);
  const g: Graph = {};
  let image: Link = def.build(g, files, r, size, sp);
  applyLoras(g, p.loras, ["sampler"], def.id === "checkpoint" ? { source: ["ckpt", 1], nodes: ["positive", "negative"] } : undefined);
  const [w, h] = [r.width, r.height];
  if (size[0] !== w || size[1] !== h) {
    // 大きな画像を lanczos で縮めると GPU のメモリを多く使った(Euros)。縮めるときは area にする
    const up = size[0] < w || size[1] < h;
    g.scale = { class_type: "ImageScale", inputs: { image, upscale_method: up ? "lanczos" : "area", width: w, height: h, crop: "center" } };
    image = ["scale", 0];
  }
  // ComfyUI の output フォルダーを増やさないよう、一時ファイルとして受け取る
  g[SAVE_NODE] = { class_type: "PreviewImage", inputs: { images: image } };
  const drawn = size[0] !== w || size[1] !== h ? `${size[0]}×${size[1]} で描いて ${w}×${h} に` : `${w}×${h}`;
  return { workflow: g, output: SAVE_NODE, detail: `${drawn} · ${sp.steps}ステップ · CFG ${sp.cfg} · ${sp.sampler} / ${sp.scheduler}${activeLoras(p.loras).map((l) => ` · LoRA ${l.name.replace(/\.safetensors$/, "")}(${l.strength})`).join("")}` };
}

// ---------------------------------------------------------------- 生成

/** 1枚の処理がこれより長ければ、止まったとみなす */
const STALL_MS = 25 * 60_000;
/** ComfyUI に送られてからこれより長く処理中なら、止まったとみなす */
const STALL_QUEUED_MS = 60 * 60_000;

export type Progress =
  | { phase: "maintenance"; seconds: number }
  | { phase: "offline" }
  | { phase: "free" }
  | { phase: "queued"; ahead: number; seconds: number }
  | { phase: "running"; seconds: number }
  | { phase: "download" };

export function progressText(p: Progress): string {
  switch (p.phase) {
    case "maintenance":
      return `ComfyUI はメンテナンス中(更新中)です。${Math.floor(p.seconds / 60)}分${String(p.seconds % 60).padStart(2, "0")}秒後に自動でやり直します`;
    case "offline":
      return "ComfyUI につながりません。少し待ってやり直しています";
    case "free":
      return "前のモデルを ComfyUI から外しています";
    case "queued":
      return `順番を待っています(前に ${p.ahead} 件 · ${p.seconds}秒)`;
    case "running":
      return `生成中(${p.seconds}秒)`;
    case "download":
      return "画像を受け取っています";
  }
}

interface HistoryEntry {
  status?: { status_str?: string; messages?: [string, { exception_message?: string; node_type?: string; timestamp?: number; nodes?: string[] }][] };
  outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[]; text?: string[] }>;
}

type Queue = { queue_running: unknown[][]; queue_pending: unknown[][] };

/** ワークフローが読み込むモデルのファイル(拡散モデル・チェックポイント・テキストエンコーダー) */
function modelFilesOf(g: Graph): string[] {
  const names = Object.values(g).flatMap((n) =>
    Object.entries(n.inputs ?? {}).filter(([k, v]) => typeof v === "string" && /^(unet_name|ckpt_name|clip_name\d*|model_name|qwen35_model|native_model)$/.test(k)).map(([, v]) => v as string),
  );
  return [...new Set(names)].sort();
}

/**
 * ComfyUI に今回とは別のモデルが載っていれば外す。
 * 大きなモデルを2つ載せたままにすると、GPU のメモリを使い切って PC ごと固まったことがあった(Euros)。
 * 載っているモデルは、直前の作業のワークフローで調べる。
 */
async function freeOtherModels(s: Url, workflow: Graph, onProgress: (p: Progress) => void): Promise<void> {
  const history = await getJson<Record<string, { prompt?: unknown[] }>>(s, "/history?max_items=1").catch(() => ({}) as Record<string, { prompt?: unknown[] }>);
  const last = Object.values(history)[0]?.prompt?.[2] as Graph | undefined;
  if (!last) return;
  const before = modelFilesOf(last);
  const now = modelFilesOf(workflow);
  // 前の作業にしかないファイルと、今回にしかないファイルの両方があるときだけ、別のモデルに切り替わったとみなす
  // (同じモデルでテキストエンコーダーだけ使う作業などでは外さない)
  const gone = before.filter((f) => !now.includes(f));
  const added = now.filter((f) => !before.includes(f));
  if (!gone.length || !added.length) return;
  onProgress({ phase: "free" });
  const res = await post(s, "/free", { unload_models: true, free_memory: true });
  if (!res.ok) return;
  // 外し終わる前に次の作業が始まらないよう、少し待つ
  await sleep(3000);
}

/** ワークフローを ComfyUI で動かして、画像を1枚受け取る。中断すると ComfyUI 側の処理も止める */
export async function runWorkflow(
  s: Url & { freeBetween?: boolean },
  built: BuiltWorkflow,
  signal: AbortSignal,
  onProgress: (p: Progress) => void,
): Promise<{ png: Uint8Array; seconds?: number }> {
  const out = await runGraph(s, built.workflow, signal, onProgress);
  const png = out.images[built.output] ?? Object.values(out.images)[0];
  if (!png) throw new Error("ComfyUI から画像を受け取れませんでした");
  return { png, seconds: out.seconds };
}

/** ComfyUI の出力。ノードの名前ごとの画像(1枚目)・画像のすべて(バッチ)・文字(Preview Any) */
export interface GraphOutputs {
  images: Record<string, Uint8Array>;
  batches: Record<string, Uint8Array[]>;
  texts: Record<string, string>;
  /** ComfyUI が処理にかけた時間(順番待ちを含まない)。測れなければ、ない */
  seconds?: number;
}

/** 処理にかけた時間。同じ内容で前の結果を使い回したときは、描いていないので測れないとみなす */
function executionSeconds(h: HistoryEntry, workflow: Graph): number | undefined {
  const m = h.status?.messages ?? [];
  const at = (k: string) => m.find(([n]) => n === k)?.[1].timestamp;
  const cached = new Set(m.filter(([n]) => n === "execution_cached").flatMap(([, d]) => d.nodes ?? []));
  const samplers = Object.entries(workflow).filter(([, n]) => /^(KSampler(Advanced)?|SamplerCustom(Advanced)?)$/.test(n.class_type));
  if (samplers.length && samplers.every(([id]) => cached.has(id))) return undefined;
  const [from, to] = [at("execution_start"), at("execution_success")];
  return from && to && to >= from ? Math.round((to - from) / 100) / 10 : undefined;
}

/** ワークフローを ComfyUI で動かして、出力をすべて受け取る。中断すると ComfyUI 側の処理も止める */
export async function runGraph(
  s: Url & { freeBetween?: boolean },
  workflow: Graph,
  signal: AbortSignal,
  onProgress: (p: Progress) => void,
): Promise<GraphOutputs> {
  const wait = { signal, onProgress };
  const send = async (): Promise<Response> => {
    for (let tries = 1; ; tries++) {
      try {
        if (s.freeBetween !== false) await freeOtherModels(s, workflow, onProgress);
        if (signal.aborted) throw new DOMException("中断しました", "AbortError");
        return await post(s, "/prompt", { prompt: workflow, client_id: "freyja" });
      } catch (e) {
        // 前の作業が終わってから送るまでの間に、メンテナンスが始まることがある
        if (!isWaitable(e) || tries >= 5) throw e;
        await waitReady(s, wait).catch((x: unknown) => {
          throw x instanceof ComfyOffline ? new Error(connectError(x)) : x;
        });
      }
    }
  };
  const res = await send();
  const sent = (await res.json().catch(() => ({}))) as { prompt_id?: string; error?: { message?: string; details?: string }; node_errors?: Record<string, { errors?: { details?: string }[] }> };
  if (!res.ok || !sent.prompt_id) {
    const nodeError = Object.values(sent.node_errors ?? {})[0]?.errors?.[0]?.details;
    throw new Error(`ComfyUI が受け付けませんでした:${[sent.error?.message, nodeError].filter(Boolean).join(" / ") || res.status}`);
  }
  const id = sent.prompt_id;
  const started = Date.now();
  // ComfyUI で処理中の作業と、それを最初に見た時刻(止まった作業の後ろに並ぶと、自分の番が来ないため)
  let runningId = "";
  let deadline = 0;
  let checked = 0;
  let ahead = -1;

  for (;;) {
    if (signal.aborted) {
      await post(s, "/queue", { delete: [id] }).catch(() => undefined);
      const q = await getJson<Queue>(s, "/queue").catch(() => ({ queue_running: [], queue_pending: [] }));
      if (q.queue_running.some((x) => x[1] === id)) await post(s, "/interrupt", {}).catch(() => undefined);
      throw new DOMException("中断しました", "AbortError");
    }
    let h: HistoryEntry | undefined;
    try {
      h = (await getJson<Record<string, HistoryEntry>>(s, `/history/${id}`))[id];
    } catch (e) {
      const cut = (why: unknown) => new Error(`生成の途中で ComfyUI との接続が切れました。ComfyUI が終了していないか確認してください(${why instanceof Error ? why.message : String(why)})`);
      if (!isWaitable(e)) throw cut(e);
      await waitReady(s, wait).catch((x: unknown) => {
        // 中断は、次の周で ComfyUI 側の作業も止める
        if (!signal.aborted) throw cut(x);
      });
      if (signal.aborted) continue;
      // 起動し直すと、送った作業は消える。待ち続けないように確かめる(列から記録へ移る間に見ないよう、列を先に見る)
      const q = await getJson<Queue>(s, "/queue");
      const known = [...q.queue_running, ...q.queue_pending].some((x) => x[1] === id) || id in (await getJson<Record<string, HistoryEntry>>(s, `/history/${id}`));
      if (!known) throw new Error("生成の途中で ComfyUI が起動し直したため、この画像は作れませんでした。もう一度作ってください。");
      continue;
    }
    if (h) {
      if (h.status?.status_str !== "success") {
        const e = h.status?.messages?.find(([k]) => k === "execution_error")?.[1];
        throw new Error(`画像を作れませんでした:${e?.exception_message?.trim() ?? "ComfyUI のログを確認してください"}`);
      }
      onProgress({ phase: "download" });
      const out: GraphOutputs = { images: {}, batches: {}, texts: {}, seconds: executionSeconds(h, workflow) };
      for (const [node, o] of Object.entries(h.outputs ?? {})) {
        if (o.text?.length) out.texts[node] = o.text.join("\n");
        for (const im of o.images ?? []) {
          const q = new URLSearchParams({ filename: im.filename, subfolder: im.subfolder, type: im.type });
          const file = await request(`${api(s)}/view?${q}`, { headers: headers(s) });
          if (!file.ok) throw new Error(`画像を受け取れませんでした(${file.status})`);
          (out.batches[node] ??= []).push(new Uint8Array(await file.arrayBuffer()));
        }
        if (out.batches[node]?.length) out.images[node] = out.batches[node][0];
      }
      return out;
    }
    if (Date.now() - checked > 3_000) {
      checked = Date.now();
      const q = await getJson<Queue>(s, "/queue").catch(() => null);
      if (q) {
        const mine = q.queue_running.some((x) => x[1] === id);
        // 待ちの列は番号(先頭の値)の小さい順に処理される
        const myNumber = q.queue_pending.find((x) => x[1] === id)?.[0] as number | undefined;
        ahead = mine ? 0 : myNumber === undefined ? 0 : q.queue_running.length + q.queue_pending.filter((x) => (x[0] as number) < myNumber).length;
        // GPU のエラーで ComfyUI の処理が止まると、処理中のまま終わらない。長すぎたら知らせる
        const running = q.queue_running[0];
        const rid = typeof running?.[1] === "string" ? running[1] : "";
        if (rid !== runningId) {
          runningId = rid;
          const created = (running?.[3] as { create_time?: number } | undefined)?.create_time;
          deadline = rid ? Math.min(Date.now() + STALL_MS, typeof created === "number" ? created + STALL_QUEUED_MS : Infinity) : 0;
        }
      }
    }
    if (deadline && Date.now() > deadline) {
      await post(s, "/queue", { delete: [id] }).catch(() => undefined);
      throw new Error("ComfyUI の処理が長い時間進んでいません。ComfyUI のコンソールにエラーが出ていれば、ComfyUI を起動し直してから作り直してください。");
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    onProgress(ahead > 0 ? { phase: "queued", ahead, seconds } : { phase: "running", seconds });
    await sleep(1000, signal);
  }
}

// ---------------------------------------------------------------- 画像のアップロード・LoRA・テンプレート

/** 画像を ComfyUI の input フォルダーに送る(同じ名前なら上書きする)。ComfyUI での名前を返す */
export async function uploadImage(s: Url, name: string, bytes: Uint8Array): Promise<string> {
  const form = new FormData();
  const type = /\.jpe?g$/i.test(name) ? "image/jpeg" : /\.webp$/i.test(name) ? "image/webp" : "image/png";
  form.append("image", new Blob([bytes as BlobPart], { type }), name);
  form.append("subfolder", "freyja");
  form.append("overwrite", "true");
  const { "Content-Type": _, ...rest } = headers(s);
  const res = await request(`${api(s)}/upload/image`, { method: "POST", headers: rest, body: form });
  if (!res.ok) throw new Error(`画像を ComfyUI に送れませんでした(${res.status})`);
  const out = (await res.json()) as { name: string; subfolder?: string };
  return out.subfolder ? `${out.subfolder}/${out.name}` : out.name;
}

/** LoRA のファイルの一覧 */
export const comfyLoraList = (s: Url) => optionsOf(s, "LoraLoaderModelOnly", "lora_name").catch(() => [] as string[]);

/** ComfyUI にそのノードがあるか */
export async function hasNodes(s: Url, names: string[]): Promise<Record<string, boolean>> {
  const found = await Promise.all(names.map((n) => getJson<Record<string, unknown>>(s, `/object_info/${n}`).then((j) => n in j, () => false)));
  return Object.fromEntries(names.map((n, i) => [n, found[i]]));
}

interface UiNode {
  type: string;
  widgets_values?: unknown[];
}

/**
 * ComfyUI の公式テンプレートの中の、長い文字の値を取り出す(プロンプトアップサンプラーのシステムプロンプトなど)。
 * アプリには写さず、ComfyUI に入っているテンプレートから読む(ComfyUI を更新すると新しい版になる)
 */
export async function templateText(s: Url, template: string, startsWith: string): Promise<string> {
  const j = await getJson<{ nodes?: UiNode[]; definitions?: { subgraphs?: { nodes?: UiNode[] }[] } }>(s, `/templates/${template}.json`, undefined, base(s));
  const nodes = [...(j.nodes ?? []), ...(j.definitions?.subgraphs ?? []).flatMap((g) => g.nodes ?? [])];
  const text = nodes.flatMap((n) => n.widgets_values ?? []).find((v): v is string => typeof v === "string" && v.startsWith(startsWith));
  if (!text) throw new Error(`ComfyUI のテンプレート ${template} に、必要な設定が見つかりません。ComfyUI を更新してください`);
  return text;
}
