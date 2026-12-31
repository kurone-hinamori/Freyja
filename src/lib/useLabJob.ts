import { useRef, useState } from "react";
import type { ModelProfile, Settings } from "../types";
import { comfyFileLists, connectError, engineOf, negativeOf, type Progress, progressText, resolveFiles, resolveSampling, type ResolvedFiles, type Sampling } from "./comfy";
import { sameMachine, unloadModel } from "./ollama";
import { withNsfwNegative } from "./prompts";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

export interface LabContext {
  signal: AbortSignal;
  files: ResolvedFiles;
  sp: Sampling;
  /** 登録したモデルの否定のプロンプト(NSFW が OFF なら nsfw などを足したもの) */
  negative: string;
  status: (text: string) => void;
  progress: (p: Progress) => void;
  /** 画像を作る前に、同じ PC の Ollama のモデルを GPU から外す */
  beforeImage: () => Promise<void>;
}

/** モデルの専用ページの作業(1つずつ)。登録したモデルのファイルと設定で動かす */
export function useLabJob(settings: Settings, profile: ModelProfile) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);

  const run = async (nsfw: boolean, job: (c: LabContext) => Promise<void>) => {
    if (abort.current) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy(true);
    setError("");
    setStatus("ComfyUI のファイルを確かめています");
    try {
      const lists = await comfyFileLists(settings, { signal: ctrl.signal, onProgress: (p) => setStatus(progressText(p)) }).catch((e: unknown) => {
        throw isAbort(e) ? e : new Error(connectError(e));
      });
      const def = engineOf(profile.engine);
      await job({
        signal: ctrl.signal,
        files: resolveFiles(profile, lists),
        sp: resolveSampling(def.sampling!, profile.sampling),
        negative: withNsfwNegative(negativeOf(profile), nsfw, def.negative),
        status: setStatus,
        progress: (p) => setStatus(progressText(p)),
        beforeImage: async () => {
          if (!settings.unloadOllama || !settings.model || !sameMachine(settings.ollamaUrl, settings.comfyUrl)) return;
          setStatus("Ollama のモデルを GPU から外しています");
          await unloadModel(settings);
        },
      });
    } catch (e) {
      if (!isAbort(e)) setError(message(e));
    } finally {
      abort.current = null;
      setBusy(false);
      setStatus("");
    }
  };

  return { busy, status, error, setError, run, stop: () => abort.current?.abort() };
}
