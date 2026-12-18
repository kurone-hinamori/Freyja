import { fetch } from "@tauri-apps/plugin-http";
import type { ModelProfile, Settings } from "../../types";
import { type FileKind, type ImageRequest, type ResolvedFiles, engineOf, FILE_SOURCE, fileKindsOf, resolveSampling } from "./engines";
import { customWorkflow } from "./custom";
import type { Graph, Link } from "./graph";

type Url = Pick<Settings, "comfyUrl">;

const base = (s: Url) => s.comfyUrl.replace(/\/+$/, "");

/** ComfyUI は Origin ヘッダーを検査するので、ComfyUI 自身のオリジンを名乗る */
function headers(s: Url): Record<string, string> {
  try {
    return { "Content-Type": "application/json", Origin: new URL(base(s)).origin };
  } catch {
    return { "Content-Type": "application/json" };
  }
}

async function getJson<T>(s: Url, path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${base(s)}${path}`, { headers: headers(s), signal });
  if (!res.ok) throw new Error(`ComfyUI エラー ${res.status}`);
  return (await res.json()) as T;
}

const post = (s: Url, path: string, body: unknown) => fetch(`${base(s)}${path}`, { method: "POST", headers: headers(s), body: JSON.stringify(body) });

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

// ---------------------------------------------------------------- 接続とファイル

export interface ComfyStats {
  version: string;
  devices: { name: string; vram_total: number; vram_free: number }[];
}

/** 接続の確認。ComfyUI のバージョンと GPU を返す */
export async function comfyStats(s: Url): Promise<ComfyStats> {
  const data = await getJson<{ system?: { comfyui_version?: string }; devices?: ComfyStats["devices"] }>(s, "/system_stats");
  return { version: data.system?.comfyui_version ?? "不明", devices: data.devices ?? [] };
}

async function optionsOf(s: Url, node: string, input: string): Promise<string[]> {
  const info = await getJson<Record<string, { input: { required: Record<string, unknown[]> } }>>(s, `/object_info/${node}`);
  const spec = info[node]?.input.required[input] ?? [];
  if (Array.isArray(spec[0])) return spec[0] as string[];
  return ((spec[1] as { options?: string[] } | undefined)?.options ?? []) as string[];
}

export type FileLists = Record<FileKind, string[]>;

/** ComfyUI にあるモデルのファイルの一覧(ノードがなければ空) */
export async function comfyFileLists(s: Url): Promise<FileLists> {
  const kinds = Object.keys(FILE_SOURCE) as FileKind[];
  // 1つも取れなければ、接続できていない
  await comfyStats(s);
  const lists = await Promise.all(kinds.map((k) => optionsOf(s, ...FILE_SOURCE[k]).catch(() => [] as string[])));
  return Object.fromEntries(kinds.map((k, i) => [k, lists[i]])) as FileLists;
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

/** モデルに必要なファイルを決める。足りないときは、足りないファイルを示すエラーにする */
export function resolveFiles(p: ModelProfile, lists: FileLists): ResolvedFiles {
  const def = engineOf(p.engine);
  const out: ResolvedFiles = {};
  const missing: string[] = [];
  for (const k of fileKindsOf(def)) {
    const spec = def.files[k]!;
    const own = p.files[k];
    const found = own ? lists[k].find((m) => m === own) : autoFile(p, k, lists[k]);
    if (found) out[k] = found;
    else if (own) missing.push(`${own}(設定で選んだファイル)`);
    else if (!spec.optional) missing.push(spec.need);
  }
  if (missing.length) throw new Error(`「${p.name}」のファイルが見つかりません:${missing.join("、")}`);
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
  return { workflow: g, output: SAVE_NODE, detail: `${drawn} · ${sp.steps}ステップ · CFG ${sp.cfg} · ${sp.sampler} / ${sp.scheduler}` };
}

// ---------------------------------------------------------------- 生成

/** 1枚の処理がこれより長ければ、止まったとみなす */
const STALL_MS = 25 * 60_000;
/** ComfyUI に送られてからこれより長く処理中なら、止まったとみなす */
const STALL_QUEUED_MS = 60 * 60_000;

export type Progress =
  | { phase: "free" }
  | { phase: "queued"; ahead: number; seconds: number }
  | { phase: "running"; seconds: number }
  | { phase: "download" };

export function progressText(p: Progress): string {
  switch (p.phase) {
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
  status?: { status_str?: string; messages?: [string, { exception_message?: string; node_type?: string }][] };
  outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }>;
}

type Queue = { queue_running: unknown[][]; queue_pending: unknown[][] };

/** ワークフローが読み込むモデルのファイル(拡散モデル・チェックポイント・テキストエンコーダー) */
function modelFilesOf(g: Graph): string[] {
  const names = Object.values(g).flatMap((n) =>
    Object.entries(n.inputs ?? {}).filter(([k, v]) => typeof v === "string" && /^(unet_name|ckpt_name|clip_name\d*)$/.test(k)).map(([, v]) => v as string),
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
  if (!before.length || before.every((f) => now.includes(f))) return;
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
): Promise<Uint8Array> {
  if (s.freeBetween !== false) await freeOtherModels(s, built.workflow, onProgress);
  if (signal.aborted) throw new DOMException("中断しました", "AbortError");

  const res = await post(s, "/prompt", { prompt: built.workflow, client_id: "freyja" });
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
    const history = await getJson<Record<string, HistoryEntry>>(s, `/history/${id}`).catch((e: unknown) => {
      throw new Error(`生成の途中で ComfyUI との接続が切れました。ComfyUI が終了していないか確認してください(${e instanceof Error ? e.message : String(e)})`);
    });
    const h = history[id];
    if (h) {
      if (h.status?.status_str !== "success") {
        const e = h.status?.messages?.find(([k]) => k === "execution_error")?.[1];
        throw new Error(`画像を作れませんでした:${e?.exception_message?.trim() ?? "ComfyUI のログを確認してください"}`);
      }
      const im = h.outputs?.[built.output]?.images?.[0] ?? Object.values(h.outputs ?? {}).find((o) => o.images?.length)?.images?.[0];
      if (!im) throw new Error("ComfyUI から画像を受け取れませんでした");
      onProgress({ phase: "download" });
      const q = new URLSearchParams({ filename: im.filename, subfolder: im.subfolder, type: im.type });
      const file = await fetch(`${base(s)}/view?${q}`, { headers: headers(s) });
      if (!file.ok) throw new Error(`画像を受け取れませんでした(${file.status})`);
      return new Uint8Array(await file.arrayBuffer());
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
