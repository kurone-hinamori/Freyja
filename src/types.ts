/** 画像生成のモデルの種類(ワークフローの組み立て方) */
export type EngineKind = "moss" | "minimax_h3" | "anima" | "checkpoint" | "custom";

/** モデルに渡すプロンプトの書き方 */
export type PromptStyle = "natural" | "tags" | "hybrid" | "japanese";

export interface SamplingParams {
  steps?: number;
  cfg?: number;
  sampler?: string;
  scheduler?: string;
}

/** ComfyUI のファイル。空なら自動で選ぶ */
export interface ModelFiles {
  unet?: string;
  clip?: string;
  vae?: string;
  ckpt?: string;
}

/** 重ねる LoRA */
export interface LoraUse {
  name: string;
  /** 強さ(1 が標準) */
  strength: number;
}

/** 登録した画像生成のモデル。モデルごとに設定を持つ */
export interface ModelProfile {
  id: string;
  /** 一覧や比較に出す名前 */
  name: string;
  engine: EngineKind;
  /** 入力の画面でチェックが入っているか */
  enabled: boolean;
  files: ModelFiles;
  /** 重ねる LoRA(上から順)。カスタムでは使わない */
  loras?: LoraUse[];
  /** 空の項目は種類の既定値 */
  sampling: SamplingParams;
  promptStyle: PromptStyle;
  /** プロンプトの前後に足す語句(画質のタグなど) */
  prefix: string;
  suffix: string;
  /** 否定のプロンプト。空なら既定 */
  negative: string;
  /** 描く大きさ(メガピクセル)。チェックポイントだけ使う */
  megapixels?: number;
  /** カスタムのワークフロー(ComfyUI の API 形式の JSON) */
  workflow?: string;
  /** 自分用のメモ */
  note: string;
}

export interface Settings {
  comfyUrl: string;
  /** 日本語からプロンプトを作る Ollama */
  ollamaUrl: string;
  model: string;
  temperature: number;
  numCtx: number;
  /** 登録したモデル(この順で生成する) */
  profiles: ModelProfile[];
  /** モデルを切り替えるとき、前のモデルを ComfyUI から外す */
  freeBetween: boolean;
  /** 画像を作る前に、同じ PC の Ollama のモデルを GPU から外す */
  unloadOllama: boolean;
  /** 前回の入力 */
  last: CompareInput;
}

export interface CompareInput {
  text: string;
  seed: number;
  /** 生成のたびに seed を変える */
  randomSeed: boolean;
  width: number;
  height: number;
  /** NSFW を許すか。OFF なら否定のプロンプトに nsfw を足し、プロンプトも穏当にする */
  nsfw: boolean;
}

export const DEFAULT_INPUT: CompareInput = { text: "", seed: 1, randomSeed: true, width: 1024, height: 1024, nsfw: false };

export const DEFAULT_SETTINGS: Settings = {
  comfyUrl: "http://127.0.0.1:8188",
  ollamaUrl: "http://127.0.0.1:11434",
  model: "",
  temperature: 0.4,
  numCtx: 8192,
  profiles: [],
  freeBetween: true,
  unloadOllama: true,
  last: DEFAULT_INPUT,
};

/** 1回の比較の、1つのモデルの結果 */
export interface RunResult {
  profileId: string;
  name: string;
  engine: EngineKind;
  prompt: string;
  negative: string;
  status: "waiting" | "running" | "done" | "error" | "aborted";
  /** 保存した画像のファイル名 */
  image?: string;
  error?: string;
  seconds?: number;
  /** 描いた大きさ・ステップ数など(結果に添える説明) */
  detail?: string;
}

/** 1回の比較 */
export interface Run {
  id: string;
  createdAt: string;
  text: string;
  seed: number;
  width: number;
  height: number;
  /** NSFW を許して作ったか(前の版の履歴にはない) */
  nsfw?: boolean;
  /** 書き方ごとのプロンプト */
  prompts: Partial<Record<PromptStyle, string>>;
  results: RunResult[];
}

export interface RunSummary {
  id: string;
  createdAt: string;
  text: string;
  seed: number;
  nsfw?: boolean;
  count: number;
  /** 一覧に出す画像(最初の数枚) */
  images: { profileId: string; name: string; image: string }[];
}
