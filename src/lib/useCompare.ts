import { useRef, useState } from "react";
import type { CompareInput, ModelProfile, PromptStyle, Run, RunResult, Settings, Shot } from "../types";
import { buildWorkflow, comfyFileLists, connectError, engineOf, type FileLists, negativeOf, progressText, resolveFiles, runWorkflow } from "./comfy";
import { makePrompts, withAffixes, withSafeTag, withNsfwNegative } from "./prompts";
import { sameMachine, unloadModel } from "./ollama";
import { countOf } from "./shots";
import { newId, saveRun, saveRunFile } from "./storage";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

/** ComfyUI の seed は 0〜2^53 未満で受け付けるが、扱いやすいよう 10 桁までにする */
export const randomSeed = () => Math.floor(Math.random() * 9_999_999_999) + 1;

export interface CompareState {
  run: Run | null;
  /** 画像のファイル名ごとの URL */
  urls: Record<string, string>;
  busy: boolean;
  /** いま何をしているか */
  status: string;
  error: string;
}

/** プロンプトの書き方ごとの、モデルに渡すプロンプトと否定のプロンプト */
function promptFor(p: ModelProfile, prompts: Run["prompts"], nsfw: boolean) {
  return {
    prompt: withAffixes(withSafeTag(prompts[p.promptStyle] ?? "", engineOf(p.engine).safeTag, nsfw), p),
    negative: withNsfwNegative(negativeOf(p), nsfw, engineOf(p.engine).negative),
  };
}

/**
 * 比較の生成。画面を移っても続くよう、App が持つ。
 * 選んだモデルで、同じ seed・同じ大きさで順番に作り、作るたびに履歴に保存する。
 * 1つのモデルを指定の枚数だけ続けて描いてから、次のモデルに移る(読み込みを1回で済ませるため)。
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

  /** ComfyUI のファイルの一覧。メンテナンス中なら、終わるまで待つ */
  const listFiles = (s: Settings, signal: AbortSignal) =>
    comfyFileLists(s, { signal, onProgress: (pr) => patch({ status: progressText(pr) }) }).catch((e: unknown) => {
      throw isAbort(e) ? e : new Error(connectError(e));
    });

  /** 1つのモデルで、決めた枚数を1枚ずつ作る(まとめて描くと、1枚あたりの時間が測れない) */
  const drawOne = async (s: Settings, p: ModelProfile, lists: FileLists, signal: AbortSignal) => {
    const run = runRef.current!;
    const { prompt, negative } = promptFor(p, run.prompts, !!run.nsfw);
    const count = countOf(run);
    const shots: Shot[] = [];
    updateResult(p.id, { status: "running", prompt, negative, error: undefined, image: undefined, seconds: undefined, shots: [] });
    try {
      const files = resolveFiles(p, lists);
      for (let i = 0; i < count; i++) {
        const seed = run.seed + i;
        const built = buildWorkflow(p, files, { prompt, negative, seed, width: run.width, height: run.height });
        updateResult(p.id, { detail: built.detail });
        const nth = count > 1 ? `(${i + 1}/${count}枚目)` : "";
        const { png, seconds } = await runWorkflow(s, built, signal, (pr) => patch({ status: `${p.name}${nth}:${progressText(pr)}` }));
        const file = i ? `${p.id}_${i + 1}.png` : `${p.id}.png`;
        await saveRunFile(run.id, file, png);
        const url = URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" }));
        setState((st) => {
          if (st.urls[file]) URL.revokeObjectURL(st.urls[file]);
          return { ...st, urls: { ...st.urls, [file]: url } };
        });
        shots.push({ seed, image: file, seconds });
        updateResult(p.id, { shots: [...shots], image: shots[0].image, seconds: shots[0].seconds });
        persist();
      }
      updateResult(p.id, { status: "done" });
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
      const lists = await listFiles(s, ctrl.signal);
      runRef.current = {
        id: newId(),
        createdAt: new Date().toISOString(),
        text: input.text,
        seed,
        width: input.width,
        height: input.height,
        nsfw: input.nsfw,
        count: Math.min(10, Math.max(1, Math.floor(input.count) || 1)),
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
      const lists = await listFiles(settings, ctrl.signal);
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
