import { useEffect, useState } from "react";
import type { EngineKind, LoraUse, ModelProfile, PromptStyle, SamplingParams, Settings } from "../types";
import {
  autoFile,
  checkWorkflow,
  ComfyMaintenance,
  connectError,
  comfyFileLists,
  comfySamplerLists,
  DEFAULT_NEGATIVE,
  ENGINES,
  engineOf,
  FILE_LABEL,
  type FileKind,
  type FileLists,
  fileKindsOf,
  PROMPT_STYLE_LABEL,
  resolveFiles,
  SAMPLING_LIMITS,
  validCfg,
  validSteps,
} from "../lib/comfy";
import { fitsTurbo, isTurbo, TURBO_NEED, TURBO_PREFIX, turboSampling } from "../lib/anima";
import { NSFW_NEGATIVE } from "../lib/prompts";
import { switchEngine } from "../lib/storage";
import { useAutoRetry } from "../lib/useAutoRetry";
import { LABS } from "./labs";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 数の入力。空なら undefined */
const parseNumber = (v: string) => (v.trim() === "" ? undefined : Number(v));

/** 選べる名前の一覧に、いまの値がなければ足す(ComfyUI に接続できないときも選べるように) */
const withNames = (list: string[], ...names: (string | undefined)[]) => [...new Set([...names.filter((n): n is string => !!n), ...list])];

/** 登録したモデル1つの設定 */
export function ProfileEditor(props: { settings: Settings; id: string; onChange: (s: Settings) => void; onBack: () => void; onOpenLab: (id: string) => void }) {
  const { settings, onChange } = props;
  const p = settings.profiles.find((x) => x.id === props.id);
  const [lists, setLists] = useState<FileLists | null>(null);
  const [samplers, setSamplers] = useState<{ samplers: string[]; schedulers: string[] }>({ samplers: [], schedulers: [] });
  const [error, setError] = useState("");

  const retry = useAutoRetry();
  const load = async () => {
    retry.cancel();
    setError("");
    try {
      setLists(await comfyFileLists(settings));
      setSamplers(await comfySamplerLists(settings).catch(() => ({ samplers: [], schedulers: [] })));
    } catch (e) {
      setLists(null);
      retry.after(e, () => void load());
      setError(e instanceof ComfyMaintenance ? connectError(e) : `ComfyUI に接続できません(${settings.comfyUrl})。起動してから「ファイルの一覧を更新」を押してください。`);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.comfyUrl]);

  if (!p) {
    return (
      <div className="page narrow">
        <p>このモデルは登録されていません。</p>
        <button onClick={props.onBack}>一覧に戻る</button>
      </div>
    );
  }

  const def = engineOf(p.engine);
  const update = (patch: Partial<ModelProfile>) => onChange({ ...settings, profiles: settings.profiles.map((x) => (x.id === p.id ? { ...x, ...patch } : x)) });
  const setFile = (k: FileKind, v: string) => update({ files: { ...p.files, [k]: v || undefined } });
  const setSampling = (patch: SamplingParams) => {
    const next: SamplingParams = { ...p.sampling, ...patch };
    for (const k of Object.keys(next) as (keyof SamplingParams)[]) if (next[k] === undefined || next[k] === "") delete next[k];
    update({ sampling: next });
  };
  const changeEngine = (engine: EngineKind) => update(switchEngine(p, engine));

  let ready: { ok: boolean; text: string } | null = null;
  if (def.id === "custom") {
    const problems = checkWorkflow(p.workflow);
    ready = problems.length ? { ok: false, text: problems.join("、") } : { ok: true, text: "使えます" };
  } else if (lists) {
    try {
      const f = resolveFiles(p, lists);
      ready = { ok: true, text: `使えます(${Object.values(f).join("、")})` };
    } catch (e) {
      ready = { ok: false, text: message(e) };
    }
  }

  const base = def.sampling;
  const loras = p.loras ?? [];
  const setLora = (i: number, patch: Partial<LoraUse>) => update({ loras: loras.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const turboFile = lists?.lora.find((m) => m.startsWith(TURBO_PREFIX));
  const turboOn = loras.some(isTurbo);
  const turboFits = fitsTurbo(p);
  const sp = p.sampling;

  return (
    <div className="page narrow">
      <header className="page-head">
        <button onClick={props.onBack}>← 一覧</button>
        <h2 className="grow">{p.name || "(名前なし)"}</h2>
        {LABS[p.engine] && (
          <button onClick={() => props.onOpenLab(p.id)} title={LABS[p.engine]!.features}>
            専用ページを開く
          </button>
        )}
      </header>

      <section className="card">
        <h3>基本</h3>
        <label className="field">
          <span>名前(比較の結果に出ます)</span>
          <input value={p.name} onChange={(e) => update({ name: e.target.value })} />
        </label>
        <label className="field">
          <span>種類</span>
          <select value={p.engine} onChange={(e) => changeEngine(e.target.value as EngineKind)}>
            {Object.values(ENGINES).map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
          <small className="muted">{def.note}</small>
        </label>
        <label className="field">
          <span>メモ</span>
          <input value={p.note} placeholder="例:LoRA なし / 公式の推奨値" onChange={(e) => update({ note: e.target.value })} />
        </label>
        {ready && <p className={ready.ok ? "muted" : "error"} style={{ margin: 0 }}>{ready.text}</p>}
      </section>

      {def.id !== "custom" && (
        <section className="card">
          <h3>ファイル(ComfyUI)</h3>
          {fileKindsOf(def).map((k) => {
            const spec = def.files[k]!;
            const list = lists?.[k] ?? [];
            const auto = lists ? autoFile(p, k, list) : undefined;
            const own = p.files[k];
            const autoLabel = spec.optional ? (k === "vae" ? "チェックポイントの VAE を使う" : "使わない") : spec.prefixes.length ? `自動${lists ? `(${auto ?? "見つかりません"})` : ""}` : "選んでください";
            return (
              <label key={k} className="field">
                <span>{FILE_LABEL[k]}</span>
                <select value={own ?? ""} onChange={(e) => setFile(k, e.target.value)}>
                  <option value="">{autoLabel}</option>
                  {own && !list.includes(own) && <option value={own}>{own}(ComfyUI にありません)</option>}
                  {list.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
          {def.id === "checkpoint" && (
            <label className="field">
              <span>描く大きさ(メガピクセル)。この面積で描いて、仕上がりの大きさに拡大・縮小します</span>
              <select value={p.megapixels ?? 1} onChange={(e) => update({ megapixels: Number(e.target.value) })}>
                <option value={0.25}>0.25(SD1.5 の 512×512 相当)</option>
                <option value={0.5}>0.5</option>
                <option value={1}>1(SDXL 系の 1024×1024 相当)</option>
                <option value={1.5}>1.5</option>
                <option value={2}>2</option>
              </select>
            </label>
          )}
          <div className="row" style={{ marginBottom: 0 }}>
            <button className="small" onClick={() => void load()}>
              ファイルの一覧を更新
            </button>
            {error && <span className="error">{error}</span>}
          </div>
        </section>
      )}

      {def.id !== "custom" && (
        <section className="card">
          <h3>LoRA</h3>
          <p className="muted small-text" style={{ marginTop: 0 }}>
            上から順に重ねます。このモデルの種類に合う LoRA を選んでください(合わないものは、効かないか絵が崩れます)。モデルの一覧で複製して、LoRA のあり・なしを比べられます。
          </p>
          {loras.map((l, i) => (
            <div key={i} className="row lora-row">
              <select className="grow" value={l.name} onChange={(e) => setLora(i, { name: e.target.value })}>
                <option value="">選んでください</option>
                {withNames(lists?.lora ?? [], l.name).map((m) => (
                  <option key={m} value={m}>
                    {m}
                    {lists && !lists.lora.includes(m) && "(ComfyUI にありません)"}
                  </option>
                ))}
              </select>
              <label className="field inline">
                <span>強さ</span>
                <input type="number" min={-2} max={2} step={0.05} value={Number.isFinite(l.strength) ? l.strength : ""} onChange={(e) => setLora(i, { strength: parseNumber(e.target.value) ?? NaN })} />
              </label>
              {!Number.isFinite(l.strength) && <small className="error">空なので使いません</small>}
              <button className="small" onClick={() => update({ loras: loras.filter((_, j) => j !== i) })}>
                外す
              </button>
            </div>
          ))}
          <div className="row" style={{ marginBottom: 0 }}>
            <button className="small" onClick={() => update({ loras: [...loras, { name: "", strength: 1 }] })}>
              ＋ LoRA を足す
            </button>
            {def.id === "anima" &&
              (turboOn || turboFits) &&
              (turboOn ? (
                <button className="small" onClick={() => update({ loras: loras.filter((l) => !isTurbo(l)), sampling: {} })}>
                  Turbo をやめる
                </button>
              ) : (
                <button className="small" disabled={!turboFile} onClick={() => turboFile && update({ loras: [...loras, { name: turboFile, strength: 1 }], sampling: turboSampling(6) })}>
                  Turbo の設定にする
                </button>
              ))}
          </div>
          {(def.id === "anima38" || def.id === "anima_delta") && (
            <p className="muted small-text" style={{ marginBottom: 0 }}>
              3.8B 用の LoRA だけが使えます。2.9B 用(Turbo LoRA など)は層の数が違うため、そのままでは正しくかかりません。
            </p>
          )}
          {def.id === "anima" && turboOn && !turboFits && (
            <p className="error" style={{ marginBottom: 0 }}>
              Turbo LoRA は 2.9B 用です。選んでいる拡散モデル({p.files.unet})には合わないかもしれません。
            </p>
          )}
          {def.id === "anima" && (turboOn || turboFits) && (
            <p className="muted small-text" style={{ marginBottom: 0 }}>
              {turboOn
                ? "Turbo では CFG を 1 にするため、否定のプロンプトは効きません(NSFW が OFF でも、抑えるのはプロンプトの内容だけです)。"
                : lists && !turboFile
                  ? `Turbo を使うには、ComfyUI に ${TURBO_NEED} が必要です。`
                  : "「Turbo の設定にする」は、Turbo LoRA・6ステップ・CFG 1・euler / simple をまとめて入れます。"}
            </p>
          )}
        </section>
      )}

      {base && (
        <section className="card">
          <h3>生成のパラメーター</h3>
          <p className="muted small-text" style={{ marginTop: 0 }}>
            空の項目は種類の既定値を使います。ステップ数は {SAMPLING_LIMITS.steps.min}〜{SAMPLING_LIMITS.steps.max} の整数、CFG は {SAMPLING_LIMITS.cfg.min} より大きく {SAMPLING_LIMITS.cfg.max}{" "}
            以下です。
          </p>
          <div className="sampling">
            <label className="field">
              <span>ステップ数(既定 {base.steps})</span>
              <input type="number" min={1} max={150} step={1} placeholder={String(base.steps)} value={sp.steps ?? ""} onChange={(e) => setSampling({ steps: parseNumber(e.target.value) })} />
              {sp.steps !== undefined && !validSteps(sp.steps) && <small className="error">範囲外のため、既定値 {base.steps} を使います</small>}
            </label>
            <label className="field">
              <span>CFG(既定 {base.cfg})</span>
              <input type="number" min={0} max={30} step={0.1} placeholder={String(base.cfg)} value={sp.cfg ?? ""} onChange={(e) => setSampling({ cfg: parseNumber(e.target.value) })} />
              {sp.cfg !== undefined && !validCfg(sp.cfg) && <small className="error">範囲外のため、既定値 {base.cfg} を使います</small>}
            </label>
            <label className="field">
              <span>サンプラー</span>
              <select value={sp.sampler ?? ""} onChange={(e) => setSampling({ sampler: e.target.value })}>
                <option value="">既定({base.sampler})</option>
                {withNames(samplers.samplers, sp.sampler).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>スケジューラー</span>
              <select value={sp.scheduler ?? ""} onChange={(e) => setSampling({ scheduler: e.target.value })}>
                <option value="">既定({base.scheduler})</option>
                {withNames(samplers.schedulers, sp.scheduler).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row" style={{ marginBottom: 0 }}>
            <button className="small" disabled={!Object.keys(sp).length} onClick={() => update({ sampling: {} })}>
              既定に戻す
            </button>
          </div>
        </section>
      )}

      {def.id === "custom" && (
        <section className="card">
          <h3>ワークフロー</h3>
          <p className="muted small-text" style={{ marginTop: 0 }}>
            ComfyUI でワークフローを開き、プロンプトの欄に <code>{"{{prompt}}"}</code>、否定のプロンプトの欄に <code>{"{{negative}}"}</code>、幅・高さに <code>{"{{width}}"}</code>{" "}
            <code>{"{{height}}"}</code>、seed に <code>{"{{seed}}"}</code> と入れてから、メニューの「Export (API)」で書き出した JSON を貼り付けます。<code>{"{{seed}}"}</code>{" "}
            がなければ、KSampler などの seed を比較の seed にそろえます。
          </p>
          <textarea className="en" rows={14} value={p.workflow ?? ""} placeholder='{"3": {"class_type": "KSampler", ...}}' onChange={(e) => update({ workflow: e.target.value })} />
        </section>
      )}

      <section className="card">
        <h3>プロンプト</h3>
        <label className="field">
          <span>書き方</span>
          <select value={p.promptStyle} onChange={(e) => update({ promptStyle: e.target.value as PromptStyle })}>
            {(Object.keys(PROMPT_STYLE_LABEL) as PromptStyle[]).map((k) => (
              <option key={k} value={k}>
                {PROMPT_STYLE_LABEL[k]}
              </option>
            ))}
          </select>
          <small className="muted">SD1.5 / SDXL 系はタグ、MOSS-Image・MiniMax-H3-Image などは英語の文章が向いています。日本語を読めるモデルなら「日本語のまま」も試せます。</small>
        </label>
        <label className="field">
          <span>前に足す語句</span>
          <input className="en" value={p.prefix} placeholder="例:masterpiece, best quality" onChange={(e) => update({ prefix: e.target.value })} />
        </label>
        <label className="field">
          <span>後ろに足す語句</span>
          <input className="en" value={p.suffix} placeholder="例:anime style" onChange={(e) => update({ suffix: e.target.value })} />
        </label>
        {def.negative ? (
          <label className="field">
            <span>否定のプロンプト(空なら既定)</span>
            <textarea className="en" rows={2} value={p.negative} placeholder={(def.defaultNegative ?? DEFAULT_NEGATIVE) || `なし(NSFW が OFF のときだけ ${NSFW_NEGATIVE})`} onChange={(e) => update({ negative: e.target.value })} />
            {p.negative.trim() && <small className="muted">書いた文は、種類を替えても残ります。空にすると、その種類の既定に戻ります。</small>}
          </label>
        ) : (
          <p className="muted small-text" style={{ margin: 0 }}>
            この種類は否定のプロンプトが効かないため、使いません。
            {p.negative.trim() && `前に書いた「${p.negative.trim()}」は残っていて、効く種類に替えると使います。`}
          </p>
        )}
      </section>
    </div>
  );
}
