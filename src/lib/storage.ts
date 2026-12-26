import { invoke } from "@tauri-apps/api/core";
import type { ModelProfile, Run, RunSummary, Settings } from "../types";
import { DEFAULT_INPUT, DEFAULT_SETTINGS } from "../types";
import { engineOf } from "./comfy";
import type { EngineKind } from "../types";

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 20);
}

/** 新しく登録するモデル(種類の既定値) */
export function newProfile(engine: EngineKind, name?: string): ModelProfile {
  const def = engineOf(engine);
  return {
    id: newId(),
    name: name ?? def.defaultName ?? def.label,
    engine,
    enabled: true,
    files: {},
    loras: [],
    sampling: {},
    promptStyle: def.promptStyle,
    prefix: engine === "checkpoint" ? "masterpiece, best quality" : "",
    suffix: "",
    negative: "",
    megapixels: engine === "checkpoint" ? 1 : undefined,
    workflow: engine === "custom" ? "" : undefined,
    note: "",
  };
}

/** 初めて起動したときに登録しておくモデル(Euros・Notos と同じ2つ) */
const STARTER: () => ModelProfile[] = () => [newProfile("moss"), newProfile("minimax_h3")];

/** アプリのデータフォルダーの settings.json から読む */
export async function loadSettings(): Promise<Settings> {
  try {
    const saved = await invoke<Partial<Settings> | null>("load_settings");
    if (!saved) return { ...DEFAULT_SETTINGS, profiles: STARTER() };
    return { ...DEFAULT_SETTINGS, ...saved, last: { ...DEFAULT_INPUT, ...saved.last }, profiles: saved.profiles ?? [] };
  } catch {
    return { ...DEFAULT_SETTINGS, profiles: STARTER() };
  }
}

export const saveSettings = (s: Settings) => invoke<void>("save_settings", { settings: s });

// ---------------------------------------------------------------- 比較の履歴

export const listRuns = () => invoke<RunSummary[]>("list_runs");
export const loadRun = (id: string) => invoke<Run>("load_run", { id });
export const saveRun = (run: Run) => invoke<void>("save_run", { run });
/** ごみ箱(履歴の .trash)に移す */
export const deleteRun = (id: string) => invoke<void>("delete_run", { id });
export const openRunsFolder = () => invoke<void>("open_runs_folder");

export const saveRunFile = (id: string, file: string, bytes: Uint8Array) => invoke<void>("save_run_file", bytes, { headers: { id, file } });
export const loadRunFile = async (id: string, file: string) => new Uint8Array(await invoke<ArrayBuffer>("load_run_file", { id, file }));

/** 保存した画像を <img> で見せる URL にする(使い終わったら URL.revokeObjectURL) */
export async function runImageUrl(id: string, file: string): Promise<string> {
  const bytes = await loadRunFile(id, file);
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/png" }));
}
