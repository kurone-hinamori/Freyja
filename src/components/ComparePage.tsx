import { useState } from "react";
import type { CompareInput, PromptStyle, Run, Settings } from "../types";
import { engineOf, PROMPT_STYLE_LABEL } from "../lib/comfy";
import { makePrompts } from "../lib/prompts";
import { type Compare, randomSeed } from "../lib/useCompare";
import { ResultGrid } from "./ResultGrid";

const SIZES: { label: string; w: number; h: number }[] = [
  { label: "正方形", w: 1024, h: 1024 },
  { label: "縦 2:3", w: 832, h: 1248 },
  { label: "縦 3:4", w: 896, h: 1200 },
  { label: "横 3:2", w: 1248, h: 832 },
  { label: "横 16:9", w: 1344, h: 768 },
  { label: "縦 9:16", w: 768, h: 1344 },
];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 大きさは 64〜4096 の 8 の倍数にする */
const clampSize = (v: number) => Math.min(4096, Math.max(64, Math.round((Number.isFinite(v) ? v : 1024) / 8) * 8));

export function ComparePage(props: { settings: Settings; onChange: (s: Settings) => void; compare: Compare; onOpenProfile: (id: string) => void }) {
  const { settings, onChange, compare } = props;
  const [input, setInput] = useState<CompareInput>(settings.last);
  const [prompts, setPrompts] = useState<Run["prompts"]>({});
  /** prompts を作ったときの文章と NSFW の設定(どちらかを変えたら作り直す) */
  const [promptsOf, setPromptsOf] = useState("");
  const [promptsNsfw, setPromptsNsfw] = useState(false);
  const [making, setMaking] = useState(false);
  const [error, setError] = useState("");

  const profiles = settings.profiles;
  const selected = profiles.filter((p) => p.enabled);
  const styles = [...new Set(selected.map((p) => p.promptStyle))] as PromptStyle[];
  const stale = promptsOf.trim() !== input.text.trim() || promptsNsfw !== input.nsfw;
  const busy = compare.busy || making;

  const set = (p: Partial<CompareInput>) => setInput((i) => ({ ...i, ...p }));
  const toggle = (id: string, enabled: boolean) => onChange({ ...settings, profiles: profiles.map((p) => (p.id === id ? { ...p, enabled } : p)) });
  const toggleAll = (enabled: boolean) => onChange({ ...settings, profiles: profiles.map((p) => ({ ...p, enabled })) });

  const makeOnly = async () => {
    setMaking(true);
    setError("");
    try {
      const made = await makePrompts(settings, input.text, styles, input.nsfw);
      setPrompts(made);
      setPromptsOf(input.text);
      setPromptsNsfw(input.nsfw);
      onChange({ ...settings, last: input });
    } catch (e) {
      setError(message(e));
    } finally {
      setMaking(false);
    }
  };

  const generate = async () => {
    setError("");
    const seed = input.randomSeed ? randomSeed() : input.seed;
    const next = { ...input, seed };
    setInput(next);
    onChange({ ...settings, last: next });
    // 文章を変えたら、前に作ったプロンプトは使わない
    const used = await compare.start(next, seed, selected, stale ? {} : prompts);
    if (used) {
      setPrompts(used);
      setPromptsOf(next.text);
      setPromptsNsfw(next.nsfw);
    }
  };

  const canGenerate = !busy && input.text.trim() !== "" && selected.length > 0;

  return (
    <div className="page">
      <header className="page-head">
        <h2>比較</h2>
      </header>

      <div className="compare-layout">
        <section className="card">
          <label className="field">
            <span>描きたい絵の説明(日本語)</span>
            <textarea
              rows={6}
              value={input.text}
              placeholder="例:夕暮れの港町で、白いワンピースの少女が海を見ている。風で髪がなびいている。"
              onChange={(e) => set({ text: e.target.value })}
            />
          </label>
          <div className="row">
            <label className="field inline">
              <span>seed</span>
              <input
                type="number"
                className="seed"
                value={input.seed}
                disabled={input.randomSeed}
                onChange={(e) => set({ seed: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
              />
            </label>
            <label className="check">
              <input type="checkbox" checked={input.randomSeed} onChange={(e) => set({ randomSeed: e.target.checked })} />
              毎回ランダム
            </label>
            {!input.randomSeed && (
              <button className="small" onClick={() => set({ seed: randomSeed() })}>
                ランダムに変える
              </button>
            )}
          </div>
          <div className="row">
            <span className="muted small-text">NSFW</span>
            <div className="segmented">
              <button className={!input.nsfw ? "active" : ""} disabled={compare.busy} onClick={() => set({ nsfw: false })}>
                OFF
              </button>
              <button className={input.nsfw ? "active" : ""} disabled={compare.busy} onClick={() => set({ nsfw: true })}>
                ON
              </button>
            </div>
            <span className="muted small-text">
              {input.nsfw
                ? "否定のプロンプトに nsfw を足さず、文章の性的な表現も和らげずにプロンプトにします"
                : "否定のプロンプトに「nsfw, nude, explicit」を足し、プロンプトも一般向けに和らげます"}
            </span>
          </div>
          <div className="row">
            <label className="field inline">
              <span>幅</span>
              <input type="number" className="size" step={8} value={input.width} onChange={(e) => set({ width: Number(e.target.value) })} onBlur={() => set({ width: clampSize(input.width) })} />
            </label>
            <label className="field inline">
              <span>高さ</span>
              <input type="number" className="size" step={8} value={input.height} onChange={(e) => set({ height: Number(e.target.value) })} onBlur={() => set({ height: clampSize(input.height) })} />
            </label>
            {SIZES.map((sz) => (
              <button key={sz.label} className={`small${input.width === sz.w && input.height === sz.h ? " active" : ""}`} onClick={() => set({ width: sz.w, height: sz.h })}>
                {sz.label}
              </button>
            ))}
          </div>
          <div className="row" style={{ marginBottom: 0 }}>
            <label className="field inline" title="モデルごとに、seed を1ずつ増やしながら続けて作る枚数">
              <span>1モデルの枚数</span>
              <select className="auto" value={input.count} disabled={busy} onChange={(e) => set({ count: Number(e.target.value) })}>
                {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            {compare.busy ? (
              <button className="primary big" onClick={compare.stop}>
                中断
              </button>
            ) : (
              <button className="primary big" disabled={!canGenerate} onClick={() => void generate()}>
                {selected.length ? `${selected.length} モデル × ${input.count}枚を生成` : "モデルを選んでください"}
              </button>
            )}
            <button disabled={busy || !input.text.trim() || !styles.length} onClick={() => void makeOnly()}>
              {making ? "プロンプトを作っています…" : "プロンプトだけ作る"}
            </button>
            {error && <span className="error">{error}</span>}
            {compare.error && <span className="error">{compare.error}</span>}
          </div>
          <p className="muted small-text" style={{ margin: "8px 0 0" }}>
            {input.count > 1
              ? "1枚目の時間にはモデルの読み込みが入ります。速さは2枚目以降の時間で比べてください。"
              : "1枚だけでは、時間にモデルの読み込みが入ります。速さを比べるなら、2枚以上にしてください。"}
          </p>
        </section>

        <section className="card">
          <div className="row">
            <h3 className="grow" style={{ margin: 0 }}>
              使うモデル
            </h3>
            <button className="small" onClick={() => toggleAll(true)}>
              すべて
            </button>
            <button className="small" onClick={() => toggleAll(false)}>
              解除
            </button>
          </div>
          {profiles.length === 0 && <p className="muted">モデルが登録されていません。左の「モデル」で登録してください。</p>}
          <ul className="model-checks">
            {profiles.map((p) => (
              <li key={p.id}>
                <label className="check grow">
                  <input type="checkbox" checked={p.enabled} disabled={compare.busy} onChange={(e) => toggle(p.id, e.target.checked)} />
                  <span className="ellipsis">{p.name}</span>
                </label>
                <span className="muted small-text">{engineOf(p.engine).label.split("(")[0]}</span>
                <button className="small ghost" onClick={() => props.onOpenProfile(p.id)}>
                  設定
                </button>
              </li>
            ))}
          </ul>
          <p className="muted small-text" style={{ margin: 0 }}>
            上から順に、同じ seed・同じ大きさで作ります。2枚目からは seed を1ずつ増やし、どのモデルも同じ番号なら同じ seed です。順番は「モデル」の画面で変えられます。
          </p>
        </section>
      </div>

      {styles.length > 0 && (
        <details className="card prompts" open={Object.keys(prompts).length > 0}>
          <summary>
            プロンプト
            {Object.keys(prompts).length > 0 && stale && <span className="tag">文章か NSFW の設定が変わったので、生成のときに作り直します</span>}
          </summary>
          <p className="muted small-text">
            生成のときに日本語の文章から作ります。作った後で直すと、直したものを使います(文章を変えるまで)。モデルごとの前後の語句は、ここに足して渡します。
          </p>
          {styles.map((st) => (
            <label key={st} className="field">
              <span>
                {PROMPT_STYLE_LABEL[st]}({selected.filter((p) => p.promptStyle === st).map((p) => p.name).join("、")})
              </span>
              <textarea
                rows={st === "tags" ? 3 : 4}
                className="en"
                value={prompts[st] ?? ""}
                disabled={busy || st === "japanese"}
                placeholder={st === "japanese" ? "日本語の文章をそのまま渡します" : "まだ作っていません"}
                onChange={(e) => {
                  setPrompts((p) => ({ ...p, [st]: e.target.value }));
                  if (!promptsOf) {
                    setPromptsOf(input.text);
                    setPromptsNsfw(input.nsfw);
                  }
                }}
              />
            </label>
          ))}
        </details>
      )}

      {!compare.run && compare.busy && <p className="running">{compare.status}</p>}
      {compare.run && (
        <ResultGrid
          run={compare.run}
          urls={compare.urls}
          busy={compare.busy}
          status={compare.status}
          canRetry={(id) => profiles.some((p) => p.id === id)}
          onRetry={(id) => {
            const p = profiles.find((x) => x.id === id);
            if (p) void compare.retry(p);
          }}
        />
      )}
    </div>
  );
}
