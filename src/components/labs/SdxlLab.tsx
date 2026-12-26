import { useState } from "react";
import { progressText, runGraph } from "../../lib/comfy";
import { makePrompts } from "../../lib/prompts";
import { checkpointGraph, DEFAULT_HIRES, DEFAULT_QUALITY, HIRES_SCALES, type HiresSetting, hiresSize, joinPrompt, MAX_TAGS, parseTagLines, validHires } from "../../lib/sdxl";
import { secondsText } from "../../lib/shots";
import { useLabJob } from "../../lib/useLabJob";
import type { LabProps } from "./index";
import { BatchSelect, batchImages, DEFAULT_LAB_INPUT, LabControls, type LabImage, type LabInput, LabResults, nextSeed } from "./LabParts";

interface Variant {
  label: string;
  tag: string;
  quality: string;
}

interface Result {
  images: LabImage[];
  caption: string;
  columns: number;
  prompts: { label: string; text: string }[];
}

/** チェックポイント(SDXL のアニメ系など)の専用ページ。高解像度の仕上げの前後と、タグごとの違いを、同じ seed で並べて比べる */
export function SdxlLab(props: LabProps) {
  const { settings, profile } = props;
  const job = useLabJob(settings, profile);
  const busy = job.busy;
  const [input, setInput] = useState<LabInput>({ ...DEFAULT_LAB_INPUT, batch: 2 });

  const [text, setText] = useState("");
  const [prompt, setPrompt] = useState("");
  /** prompt のもとにした文章と NSFW。変わったら作り直す */
  const [promptFrom, setPromptFrom] = useState<{ text: string; nsfw: boolean } | null>(null);
  const stale = !!text.trim() && (!prompt.trim() || promptFrom?.text !== text || promptFrom.nsfw !== input.nsfw);

  const [useHires, setUseHires] = useState(false);
  const [hires, setHires] = useState<HiresSetting>(DEFAULT_HIRES);
  const [useTags, setUseTags] = useState(false);
  const [tagText, setTagText] = useState("");
  const [plainTag, setPlainTag] = useState(true);
  const [compareQuality, setCompareQuality] = useState(false);
  const [quality, setQuality] = useState(profile.prefix.trim() || DEFAULT_QUALITY);
  const [result, setResult] = useState<Result | null>(null);

  const tags = useTags ? parseTagLines(tagText) : [];
  const tooMany = tags.length > MAX_TAGS;
  const hiresOk = !useHires || validHires(hires);
  const tagList = tags.length ? [...(plainTag ? [{ label: "タグなし", tag: "" }] : []), ...tags] : [{ label: "", tag: "" }];
  const qualityList = compareQuality
    ? [
        { label: "品質タグなし", quality: "" },
        { label: "品質タグあり", quality },
      ]
    : [{ label: "", quality: profile.prefix }];
  const variants: Variant[] = tagList.flatMap((t) =>
    qualityList.map((q) => ({ tag: t.tag, quality: q.quality, label: [t.label, q.label].filter(Boolean).join(" · ") })),
  );

  const preparePrompt = async (signal: AbortSignal, status: (t: string) => void): Promise<string> => {
    if (!stale) return prompt.trim();
    status("日本語の文章からプロンプトを作っています(Ollama)");
    const made = (await makePrompts(settings, text, [profile.promptStyle], input.nsfw, signal))[profile.promptStyle] ?? "";
    setPrompt(made);
    setPromptFrom({ text, nsfw: input.nsfw });
    return made;
  };

  const promptOnly = () =>
    job.run(input.nsfw, async (c) => {
      await preparePrompt(c.signal, c.status);
    });

  const draw = () =>
    job.run(input.nsfw, async (c) => {
      const body = await preparePrompt(c.signal, c.status);
      if (!body) throw new Error("描きたい絵を書いてください");
      const seed = nextSeed(input);
      setInput((i) => ({ ...i, seed }));
      await c.beforeImage();

      const groups: { label: string; images?: Uint8Array[]; note: string }[] = [];
      const prompts: Result["prompts"] = [];
      const perVariant = useHires ? 2 : 1;
      const planned = variants.length * perVariant;
      for (const [i, v] of variants.entries()) {
        const step = variants.length > 1 ? `${i + 1}/${variants.length} ${v.label}` : profile.name;
        c.status(step);
        const full = joinPrompt(v.quality, v.tag, body, profile.suffix);
        const { graph, drawn } = checkpointGraph({
          profile,
          files: c.files,
          prompt: full,
          negative: c.negative,
          seed,
          width: input.width,
          height: input.height,
          batch: input.batch,
          sp: c.sp,
          hires: useHires ? hires : undefined,
        });
        const out = await runGraph(settings, graph, c.signal, (p) => c.status(`${step}:${progressText(p)}`));
        if (!out.batches.image?.length || (useHires && !out.batches.hires?.length)) throw new Error("ComfyUI から画像を受け取れませんでした");
        const base = `${c.sp.steps}ステップ · CFG ${c.sp.cfg} · ${c.sp.sampler}/${c.sp.scheduler}`;
        const time = out.seconds === undefined ? "" : ` · ${secondsText(out.seconds)}`;
        if (useHires) {
          const [w, h] = hiresSize(drawn, hires.scale);
          groups.push({ label: [v.label, "仕上げ前"].filter(Boolean).join(" · "), images: out.batches.image, note: `${drawn[0]}×${drawn[1]} · ${base}` });
          groups.push({
            label: [v.label, "仕上げ後"].filter(Boolean).join(" · "),
            images: out.batches.hires,
            note: `${w}×${h} · 仕上げ ${hires.steps}ステップ · 強さ ${hires.denoise}${time && `${time}(仕上げ前の分も含む)`}`,
          });
        } else {
          groups.push({ label: v.label || profile.name, images: out.batches.image, note: `${base}${time}` });
        }
        prompts.push({ label: v.label, text: full });
        // 1つの条件が終わるたびに出す(中断しても、できた分は残る)
        setResult({
          images: batchImages(groups),
          caption: `seed ${seed} · NSFW ${input.nsfw ? "ON" : "OFF"}`,
          // 仕上げの前後が隣り合うよう、列は偶数にする
          columns: planned > 1 ? Math.min(planned, 4) : Math.min(input.batch, 4),
          prompts: [...prompts],
        });
      }
    });

  const total = variants.length * input.batch;

  return (
    <div className="page">
      <header className="page-head">
        <h2 className="grow">
          {profile.name}
          <span className="reading">チェックポイントの専用ページ</span>
        </h2>
        <button onClick={props.onOpenSettings}>このモデルの設定</button>
      </header>
      <p className="muted">
        高解像度の仕上げの前後と、絵師・キャラクター・品質のタグの効き目を、同じ seed で並べて比べます。NoobAI-XL や WAI-illustrious など、SDXL のアニメ系のモデルに向いています。ファイルとステップ数、LoRA は、このモデルの設定を使います。
      </p>

      <section className="card">
        <LabControls value={input} onChange={setInput} disabled={busy} />
        <div className="art-bilingual">
          <label className="field">
            <span>描きたい絵(日本語)</span>
            <textarea rows={5} value={text} disabled={busy} placeholder="例:夏の海辺で、麦わら帽子をかぶった銀髪の少女が振り返る" onChange={(e) => setText(e.target.value)} />
          </label>
          <label className="field">
            <span>プロンプト(生成のときに Ollama で作ります。直すこともできます)</span>
            <textarea
              rows={5}
              className={`en${stale && prompt ? " art-stale" : ""}`}
              value={prompt}
              disabled={busy}
              onChange={(e) => {
                setPrompt(e.target.value);
                setPromptFrom({ text, nsfw: input.nsfw });
              }}
            />
          </label>
        </div>
        <div className="row">
          <button className="small" disabled={busy || !stale} onClick={() => void promptOnly()}>
            プロンプトだけ作る
          </button>
          {stale && prompt && <span className="muted small-text">文章か NSFW を変えたので、生成のときに作り直します。</span>}
        </div>

        <div className="lab-options">
          <label className="check">
            <input type="checkbox" checked={useHires} disabled={busy} onChange={(e) => setUseHires(e.target.checked)} />
            <span>
              <strong>高解像度の仕上げ</strong>
              <span className="muted small-text">一度描いた画像を広げ、弱く描き直して細部を整えます。仕上げる前の画像と並べます。</span>
            </span>
          </label>
          {useHires && (
            <div className="lab-sub">
              <div className="row">
                <label className="field inline">
                  <span>倍率</span>
                  <select value={hires.scale} disabled={busy} onChange={(e) => setHires((h) => ({ ...h, scale: Number(e.target.value) }))}>
                    {HIRES_SCALES.map((n) => (
                      <option key={n} value={n}>
                        {n}倍
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field inline">
                  <span>強さ</span>
                  <input type="number" className="size" min={0.05} max={1} step={0.05} value={Number.isNaN(hires.denoise) ? "" : hires.denoise} disabled={busy} onChange={(e) => setHires((h) => ({ ...h, denoise: e.target.valueAsNumber }))} />
                </label>
                <label className="field inline">
                  <span>ステップ</span>
                  <input type="number" className="size" min={1} max={100} value={Number.isNaN(hires.steps) ? "" : hires.steps} disabled={busy} onChange={(e) => setHires((h) => ({ ...h, steps: e.target.valueAsNumber }))} />
                </label>
              </div>
              {hiresOk ? (
                <p className="muted small-text" style={{ margin: 0 }}>
                  強さは 0.35〜0.5 が目安です。大きいほど細部が増えますが、元の絵から変わり、崩れることもあります。
                </p>
              ) : (
                <p className="error">強さは 0.05〜1、ステップは 1〜100 の整数にしてください。</p>
              )}
            </div>
          )}

          <label className="check">
            <input type="checkbox" checked={useTags} disabled={busy} onChange={(e) => setUseTags(e.target.checked)} />
            <span>
              <strong>絵師・キャラクターのタグ</strong>
              <span className="muted small-text">タグを1行ずつ入れ替えて、画風やキャラクターの再現を比べます。学習していない名前では、あまり変わりません。</span>
            </span>
          </label>
          {useTags && (
            <div className="lab-sub">
              <label className="field">
                <span>タグ(1行に1組、{MAX_TAGS}組まで。1行の中はカンマで区切れます)</span>
                <textarea rows={4} className="en" value={tagText} disabled={busy} placeholder={"hatsune miku, vocaloid\nhakurei reimu, touhou"} onChange={(e) => setTagText(e.target.value)} />
              </label>
              <label className="check">
                <input type="checkbox" checked={plainTag} disabled={busy} onChange={(e) => setPlainTag(e.target.checked)} />
                タグなしとも並べる
              </label>
              {tooMany && (
                <p className="error">
                  タグは{MAX_TAGS}組までにしてください(いま{tags.length}組)。
                </p>
              )}
            </div>
          )}

          <label className="check">
            <input type="checkbox" checked={compareQuality} disabled={busy} onChange={(e) => setCompareQuality(e.target.checked)} />
            <span>
              <strong>品質タグのあり・なし</strong>
              <span className="muted small-text">
                先頭に足す品質タグの効き目を並べて確かめます。チェックしないときは、モデルの設定の「前に足す語句」({profile.prefix.trim() || "なし"})を使います。
              </span>
            </span>
          </label>
          {compareQuality && (
            <label className="field lab-sub">
              <span>品質タグ</span>
              <input className="en" value={quality} disabled={busy} onChange={(e) => setQuality(e.target.value)} />
            </label>
          )}
        </div>

        <div className="row" style={{ marginBottom: 0 }}>
          <BatchSelect value={input.batch} disabled={busy} onChange={(batch) => setInput((i) => ({ ...i, batch }))} />
          {busy ? (
            <button className="primary big" onClick={job.stop}>
              中断
            </button>
          ) : (
            <button
              className="primary big"
              disabled={(!text.trim() && !prompt.trim()) || tooMany || (useTags && !tags.length) || !hiresOk || (compareQuality && !quality.trim())}
              onClick={() => void draw()}
            >
              生成
            </button>
          )}
          <span className="muted small-text">
            {variants.length > 1 ? `${variants.length}通り × ${input.batch}枚 = 合計${total}枚` : `合計${total}枚`}
            {useHires && "(それぞれ仕上げの前後)"}
          </span>
        </div>
        {busy && job.status && <p className="running" style={{ marginBottom: 0 }}>{job.status}</p>}
        {job.error && <p className="error" style={{ marginBottom: 0 }}>{job.error}</p>}
      </section>

      {result && (
        <>
          <LabResults images={result.images} columns={result.columns} caption={result.caption} />
          <details className="prompt">
            <summary>渡したプロンプト</summary>
            {result.prompts.map((p, i) => (
              <div key={i} className="field">
                {p.label && <span>{p.label}</span>}
                <pre className="box">{p.text}</pre>
              </div>
            ))}
          </details>
        </>
      )}
    </div>
  );
}
