import { useRef, useState } from "react";
import type { CompareInput, ModelProfile, PromptStyle, Run, RunResult, Settings } from "../types";
import { buildWorkflow, comfyFileLists, DEFAULT_NEGATIVE, engineOf, type FileLists, progressText, resolveFiles, runWorkflow } from "./comfy";
import { makePrompts, withAffixes, withNsfwNegative } from "./prompts";
import { sameMachine, unloadModel } from "./ollama";
import { newId, saveRun, saveRunFile } from "./storage";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

/** ComfyUI の seed は 0〜2^53 未満で受け付けるが、扱いやすいよう 10 桁までにする */
export const randomSeed = () => Math.floor(Math.random() * 9_999_999_999) + 1;

export interface CompareState {
  run: Run | null;
  /** プロフィールの id ごとの、画像の URL */
  urls: Record<string, string>;
  busy: boolean;
  /** いま何をしているか */
  status: string;
  error: string;
}

/** プロンプトの書き方ごとの、モデルに渡すプロンプトと否定のプロンプト */
function promptFor(p: ModelProfile, prompts: Run["prompts"], nsfw: boolean) {
  const def = engineOf(p.engine);
  return {
    prompt: withAffixes(prompts[p.promptStyle] ?? "", p),
    negative: def.negative ? withNsfwNegative(p.negative.trim() || DEFAULT_NEGATIVE, nsfw) : "",
  };
}

/**
 * 比較の生成。画面を移っても続くよう、App が持つ。
 * 選んだモデルで、同じ seed・同じ大きさで順番に1枚ずつ作り、作るたびに履歴に保存する。
 */
export function useCompare(settings: Settings) {
  const [state, setState] = useState<CompareState>({ run: null, urls: {}, busy: false, status: "", error: "" });
  const abort = useRef<AbortController | null>(null);
  // 生成中に設定が変わっても、始めたときの設定で続ける
  const runRef = useRef<Run | null>(null);

  const patch = (p: Partial<CompareState>) => setState((s) => ({ ...s, ...p }));

  const updateResult = (profileId: string, r: Partial<RunResult>) => {
    const run = runRef.current;
    if (!run) return;
    runRef.current = { ...run, results: run.results.map((x) => (x.profileId === profileId ? { ...x, ...r } : x)) };
    setState((s) => ({ ...s, run: runRef.current }));
  };

  const persist = () => {
    const run = runRef.current;
    if (run) void saveRun(run).catch(() => undefined);
  };

  /** 1つのモデルで1枚作る */
  const drawOne = async (s: Settings, p: ModelProfile, lists: FileLists, signal: AbortSignal) => {
    const run = runRef.current!;
    const { prompt, negative } = promptFor(p, run.prompts, !!run.nsfw);
    const started = Date.now();
    updateResult(p.id, { status: "running", prompt, negative, error: undefined });
    try {
      const files = resolveFiles(p, lists);
      const built = buildWorkflow(p, files, { prompt, negative, seed: run.seed, width: run.width, height: run.height });
      updateResult(p.id, { detail: built.detail });
      const png = await runWorkflow(s, built, signal, (pr) => patch({ status: `${p.name}:${progressText(pr)}` }));
      const file = `${p.id}.png`;
      await saveRunFile(run.id, file, png);
      const url = URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" }));
      setState((st) => {
        if (st.urls[p.id]) URL.revokeObjectURL(st.urls[p.id]);
        return { ...st, urls: { ...st.urls, [p.id]: url } };
      });
      updateResult(p.id, { status: "done", image: file, seconds: Math.round((Date.now() - started) / 1000) });
    } catch (e) {
      updateResult(p.id, isAbort(e) ? { status: "aborted" } : { status: "error", error: message(e) });
      if (isAbort(e)) throw e;
    } finally {
      persist();
    }
  };

  /** ComfyUI と同じ PC の Ollama のモデルを外す(GPU を取り合って ComfyUI が止まったことがあった:Notos) */
  const freeOllama = async (s: Settings) => {
    if (!s.unloadOllama || !s.model || !sameMachine(s.ollamaUrl, s.comfyUrl)) return;
    patch({ status: "Ollama のモデルを GPU から外しています" });
    await unloadModel(s);
  };

  /** 比較を始める。prompts は画面で直したプロンプト(書き方が足りなければ作る) */
  const start = async (input: CompareInput, seed: number, profiles: ModelProfile[], prompts: Run["prompts"]): Promise<Run["prompts"] | null> => {
    if (state.busy) return null;
    const ctrl = new AbortController();
    abort.current = ctrl;
    const s = settings;
    for (const u of Object.values(state.urls)) URL.revokeObjectURL(u);
    patch({ busy: true, error: "", urls: {}, run: null, status: "準備しています" });
    try {
      const styles = [...new Set(profiles.map((p) => p.promptStyle))] as PromptStyle[];
      const missing = styles.filter((st) => !prompts[st]?.trim());
      let all = { ...prompts };
      if (missing.length) {
        patch({ status: "日本語の文章からプロンプトを作っています(Ollama)" });
        all = { ...all, ...(await makePrompts(s, input.text, missing, input.nsfw, ctrl.signal)) };
      }
      patch({ status: "ComfyUI のファイルを確かめています" });
      const lists = await comfyFileLists(s).catch((e: unknown) => {
        throw new Error(`ComfyUI に接続できません。ComfyUI が起動しているか確認してください。(${message(e)})`);
      });
      runRef.current = {
        id: newId(),
        createdAt: new Date().toISOString(),
        text: input.text,
        seed,
        width: input.width,
        height: input.height,
        nsfw: input.nsfw,
        prompts: all,
        results: profiles.map((p) => ({ profileId: p.id, name: p.name, engine: p.engine, ...promptFor(p, all, input.nsfw), status: "waiting" })),
      };
      patch({ run: runRef.current });
      persist();
      await freeOllama(s);
      for (const p of profiles) {
        if (ctrl.signal.aborted) break;
        await drawOne(s, p, lists, ctrl.signal).catch((e: unknown) => {
          if (!isAbort(e)) throw e;
        });
      }
      return all;
    } catch (e) {
      if (!isAbort(e)) patch({ error: message(e) });
      return null;
    } finally {
      // 中断したときは、まだの分を「中断」にする
      if (ctrl.signal.aborted && runRef.current) {
        runRef.current = { ...runRef.current, results: runRef.current.results.map((r) => (r.status === "waiting" || r.status === "running" ? { ...r, status: "aborted" } : r)) };
        persist();
      }
      abort.current = null;
      setState((st) => ({ ...st, run: runRef.current, busy: false, status: "" }));
    }
  };

  /** 1つのモデルだけ作り直す(同じ seed・同じプロンプト) */
  const retry = async (profile: ModelProfile) => {
    if (state.busy || !runRef.current) return;
    if (!runRef.current.results.some((r) => r.profileId === profile.id)) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    patch({ busy: true, error: "", status: "ComfyUI のファイルを確かめています" });
    try {
      // プロンプトの書き方を変えていたら、その書き方のプロンプトを作る
      const run = runRef.current;
      if (!run.prompts[profile.promptStyle]) {
        patch({ status: "プロンプトを作っています(Ollama)" });
        const made = await makePrompts(settings, run.text, [profile.promptStyle], !!run.nsfw, ctrl.signal);
        runRef.current = { ...run, prompts: { ...run.prompts, ...made } };
      }
      const lists = await comfyFileLists(settings);
      await freeOllama(settings);
      await drawOne(settings, profile, lists, ctrl.signal);
    } catch (e) {
      if (!isAbort(e)) patch({ error: message(e) });
    } finally {
      abort.current = null;
      patch({ busy: false, status: "" });
    }
  };

  const stop = () => abort.current?.abort();

  /** 履歴の比較を開いて、続きを作り直せるようにする */
  const show = (run: Run, urls: Record<string, string>) => {
    if (state.busy) return;
    for (const u of Object.values(state.urls)) URL.revokeObjectURL(u);
    runRef.current = run;
    setState({ run, urls, busy: false, status: "", error: "" });
  };

  return { ...state, start, retry, stop, show };
}

export type Compare = ReturnType<typeof useCompare>;
