import { useEffect, useMemo, useState } from "react";
import type { ModelProfile, Settings } from "../../types";
import { comfyLoraList, runGraph, templateText, uploadImage } from "../../lib/comfy";
import { editGraph, editSize, enhanceOnlyGraph, enhancerGraph, type LayoutBox, layoutGraph, staleBox, UPSAMPLER_START, UPSAMPLER_TEMPLATE } from "../../lib/moss";
import { translateTexts } from "../../lib/prompts";
import { useLabJob } from "../../lib/useLabJob";
import { BatchSelect, batchImages, DEFAULT_LAB_INPUT, LabControls, type LabImage, type LabInput, LabResults, nextSeed } from "./LabParts";
import { LayoutEditor } from "./LayoutEditor";

type Tab = "enhancer" | "layout" | "edit";

const TAB_LABEL: Record<Tab, string> = { enhancer: "プロンプトエンハンサー", layout: "レイアウト(BBOX)", edit: "画像編集(Edit LoRA)" };

/** ComfyUI のテンプレートから読んだ、エンハンサーのシステムプロンプト(ComfyUI の URL ごと) */
const upsamplerCache = new Map<string, string>();
async function upsamplerPrompt(s: Settings): Promise<string> {
  const hit = upsamplerCache.get(s.comfyUrl);
  if (hit) return hit;
  const text = await templateText(s, UPSAMPLER_TEMPLATE, UPSAMPLER_START);
  upsamplerCache.set(s.comfyUrl, text);
  return text;
}

/** 画像の縦横の大きさ */
function imageSize(bytes: Uint8Array): Promise<[number, number]> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
    const img = new Image();
    img.onload = () => {
      resolve([img.naturalWidth, img.naturalHeight]);
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      reject(new Error("画像として読めませんでした"));
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

/** MOSS-Image の専用ページ。比較の画面にはない、このモデルだけの機能を試す */
export function MossLab(props: { settings: Settings; profile: ModelProfile; onOpenSettings: () => void }) {
  const { settings, profile } = props;
  const job = useLabJob(settings, profile);
  const [tab, setTab] = useState<Tab>("enhancer");
  const [input, setInput] = useState<LabInput>(DEFAULT_LAB_INPUT);
  const setSeed = (seed: number) => setInput((i) => ({ ...i, seed }));

  // ---------------------------------------------------------------- エンハンサー
  const [enhText, setEnhText] = useState("");
  const [enhCompare, setEnhCompare] = useState(true);
  const [enhResult, setEnhResult] = useState<{ caption: string; images: LabImage[]; seed: number; pairs: boolean } | null>(null);

  const runEnhancer = () =>
    job.run(input.nsfw, async (c) => {
      const seed = nextSeed(input);
      setSeed(seed);
      c.status("エンハンサーのシステムプロンプトを ComfyUI のテンプレートから読んでいます");
      const system = await upsamplerPrompt(settings);
      await c.beforeImage();
      const g = enhancerGraph({ files: c.files, sp: c.sp, seed, width: input.width, height: input.height, negative: c.negative, batch: input.batch }, enhText, system, enhCompare);
      const out = await runGraph(settings, g, c.signal, c.progress);
      const caption = out.texts.upsamplerText ?? "";
      const images = batchImages([
        { label: "エンハンサーあり", images: out.batches.enhImage, note: caption },
        { label: "エンハンサーなし", images: out.batches.plainImage, note: enhText },
      ]);
      setEnhResult({ caption, images, seed, pairs: enhCompare });
    });

  // ---------------------------------------------------------------- レイアウト
  const [summaryJa, setSummaryJa] = useState("");
  const [summary, setSummary] = useState("");
  const [summaryFrom, setSummaryFrom] = useState("");
  const [boxes, setBoxes] = useState<LayoutBox[]>([]);
  const [layoutCompare, setLayoutCompare] = useState(true);
  const [useBackdrop, setUseBackdrop] = useState(true);
  const [layoutResult, setLayoutResult] = useState<{ images: LabImage[]; prompt: string; seed: number; pairs: boolean } | null>(null);
  const summaryStale = !!summaryJa.trim() && summaryJa !== summaryFrom;

  /** 直した日本語を英語に訳す(全体の説明と枠の説明) */
  const translateStale = async (signal: AbortSignal, status: (t: string) => void): Promise<{ summary: string; boxes: LayoutBox[] }> => {
    const texts: Record<string, string> = {};
    if (summaryStale || (!summary.trim() && summaryJa.trim())) texts.summary = summaryJa;
    for (const b of boxes) if (staleBox(b) || (!b.caption.trim() && b.captionJa.trim())) texts[b.id] = b.captionJa;
    if (!Object.keys(texts).length) return { summary, boxes };
    status("日本語の説明を英語に訳しています(Ollama)");
    const en = await translateTexts(settings, texts, input.nsfw, signal);
    const nextSummary = "summary" in texts ? en.summary : summary;
    const nextBoxes = boxes.map((b) => (b.id in en ? { ...b, caption: en[b.id], captionFrom: b.captionJa } : b));
    if ("summary" in texts) {
      setSummary(nextSummary);
      setSummaryFrom(summaryJa);
    }
    setBoxes(nextBoxes);
    return { summary: nextSummary, boxes: nextBoxes };
  };

  const translateOnly = () =>
    job.run(input.nsfw, async (c) => {
      await translateStale(c.signal, c.status);
    });

  const enhanceSummary = () =>
    job.run(input.nsfw, async (c) => {
      const t = await translateStale(c.signal, c.status);
      c.status("エンハンサーのシステムプロンプトを ComfyUI のテンプレートから読んでいます");
      const system = await upsamplerPrompt(settings);
      await c.beforeImage();
      c.status("エンハンサーで全体の説明を詳しくしています");
      const out = await runGraph(settings, enhanceOnlyGraph(c.files, t.summary || summaryJa, system, nextSeed(input)), c.signal, c.progress);
      const text = out.texts.upsamplerText?.trim();
      if (!text) throw new Error("エンハンサーから文を受け取れませんでした");
      setSummary(text);
      setSummaryFrom(summaryJa);
    });

  const runLayout = () =>
    job.run(input.nsfw, async (c) => {
      const t = await translateStale(c.signal, c.status);
      if (!t.summary.trim() && !t.boxes.length) throw new Error("全体の説明か枠を入れてください");
      const seed = nextSeed(input);
      setSeed(seed);
      await c.beforeImage();
      const { g, prompt } = layoutGraph({ files: c.files, sp: c.sp, seed, width: input.width, height: input.height, negative: c.negative, batch: input.batch }, t.summary, t.boxes, layoutCompare);
      const out = await runGraph(settings, g, c.signal, c.progress);
      const images = batchImages([
        { label: "枠あり", images: out.batches.layoutImage },
        { label: "枠なし(全体の説明だけ)", images: out.batches.plainImage, note: t.summary },
      ]);
      setLayoutResult({ images, prompt, seed, pairs: layoutCompare });
    });

  const backdropBytes = useBackdrop ? layoutResult?.images[0]?.png : undefined;
  const backdrop = useMemo(() => (backdropBytes ? URL.createObjectURL(new Blob([backdropBytes as BlobPart], { type: "image/png" })) : undefined), [backdropBytes]);
  useEffect(() => () => void (backdrop && URL.revokeObjectURL(backdrop)), [backdrop]);

  // ---------------------------------------------------------------- 画像編集
  const [lora, setLora] = useState<string | null | undefined>(undefined);
  const [source, setSource] = useState<{ name: string; bytes: Uint8Array; size: [number, number] } | null>(null);
  const [instruction, setInstruction] = useState("");
  const [editResult, setEditResult] = useState<{ images: LabImage[]; seed: number } | null>(null);
  const [over, setOver] = useState(false);

  useEffect(() => {
    if (tab !== "edit" || lora !== undefined) return;
    void comfyLoraList(settings).then((list) => setLora(list.find((m) => m.startsWith("moss_image_edit")) ?? null));
  }, [tab, lora, settings]);

  const pick = async (file: File) => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      setSource({ name: file.name, bytes, size: await imageSize(bytes) });
      setEditResult(null);
    } catch (e) {
      job.setError(e instanceof Error ? e.message : String(e));
    }
  };

  const sourceUrl = useMemo(() => (source ? URL.createObjectURL(new Blob([source.bytes as BlobPart])) : ""), [source]);
  useEffect(() => () => void (sourceUrl && URL.revokeObjectURL(sourceUrl)), [sourceUrl]);

  const runEdit = () =>
    job.run(input.nsfw, async (c) => {
      if (!source || !lora) return;
      const seed = nextSeed(input);
      setSeed(seed);
      c.status("元の画像を ComfyUI に送っています");
      const ext = /\.(png|jpe?g|webp)$/i.exec(source.name)?.[0] ?? ".png";
      const name = await uploadImage(settings, `edit_source${ext}`, source.bytes);
      await c.beforeImage();
      const size = editSize(...source.size);
      const out = await runGraph(settings, editGraph({ files: c.files, seed, negative: c.negative, batch: input.batch }, name, size, instruction, lora), c.signal, c.progress);
      if (!out.batches.editImage?.length) throw new Error("ComfyUI から画像を受け取れませんでした");
      setEditResult({ images: [{ label: "元の画像", png: source.bytes }, ...batchImages([{ label: "編集後", images: out.batches.editImage, note: instruction }])], seed });
    });

  const continueEdit = async (i: number) => {
    const png = editResult?.images[i]?.png;
    if (!png) return;
    setSource({ name: "edited.png", bytes: png, size: await imageSize(png) });
    setEditResult(null);
  };

  // ---------------------------------------------------------------- 画面
  const busy = job.busy;
  const stopOr = (label: string, disabled: boolean, run: () => void) =>
    <>
      <BatchSelect value={input.batch} disabled={busy} onChange={(batch) => setInput((i) => ({ ...i, batch }))} />
      {busy ? (
        <button className="primary big" onClick={job.stop}>
          中断
        </button>
      ) : (
        <button className="primary big" disabled={disabled} onClick={run}>
          {label}
        </button>
      )}
    </>;

  return (
    <div className="page">
      <header className="page-head">
        <h2 className="grow">
          {profile.name}
          <span className="reading">MOSS-Image の専用ページ</span>
        </h2>
        <button onClick={props.onOpenSettings}>このモデルの設定</button>
      </header>
      <p className="muted">
        比較の画面にはない、MOSS-Image だけの機能を試します。ファイルとステップ数などは、このモデルの設定を使います。ワークフローは ComfyUI の公式テンプレートと同じ設定です。
      </p>

      <div className="tabs">
        {(Object.keys(TAB_LABEL) as Tab[]).map((t) => (
          <button key={t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>

      <section className="card tab-body">
        <LabControls value={input} onChange={setInput} disabled={busy} noSize={tab === "edit"} />

        {tab === "enhancer" && (
          <>
            <p className="muted small-text">
              MOSS-Image のテキストエンコーダー(Qwen3.5)が、短い指示を詳しい英語のキャプションに書き直してから描きます(公式テンプレートのプロンプトアップサンプラー)。日本語のまま書けます。「」で囲んだ文字は、原文のまま絵に描かれます。
            </p>
            <label className="field">
              <span>描きたい絵(短くて構いません)</span>
              <textarea rows={4} value={enhText} disabled={busy} placeholder="例:雨の夜の路地裏で、傘をさした猫耳の少女。看板に「喫茶 もりのね」" onChange={(e) => setEnhText(e.target.value)} />
            </label>
            <div className="row" style={{ marginBottom: 0 }}>
              {stopOr("生成", !enhText.trim(), () => void runEnhancer())}
              <label className="check">
                <input type="checkbox" checked={enhCompare} disabled={busy} onChange={(e) => setEnhCompare(e.target.checked)} />
                エンハンサーなし(書いた文のまま)と同じ seed で並べる
              </label>
            </div>
          </>
        )}

        {tab === "layout" && (
          <>
            <p className="muted small-text">
              人物・物・文字の枠を置いて、その位置に描かせます(Notos の表紙と同じ作り方)。日本語の説明は、生成のときに Ollama で英語に訳します。各枠の説明には「右下」などの位置の言葉も足して渡します(小さい枠の位置を守らせるため)。
            </p>
            <div className="art-bilingual">
              <label className="field">
                <span>全体の説明(日本語)</span>
                <textarea rows={3} value={summaryJa} disabled={busy} placeholder="例:夕暮れの港町を描いたアニメ調のポスター" onChange={(e) => setSummaryJa(e.target.value)} />
              </label>
              <label className="field">
                <span>英語(生成に使います)</span>
                <textarea
                  rows={3}
                  className={`en${summaryStale ? " art-stale" : ""}`}
                  value={summary}
                  disabled={busy}
                  onChange={(e) => {
                    setSummary(e.target.value);
                    setSummaryFrom(summaryJa);
                  }}
                />
              </label>
            </div>
            <div className="row">
              <button className="small" disabled={busy || (!summaryJa.trim() && !boxes.some(staleBox))} onClick={() => void translateOnly()}>
                英語に訳す(Ollama)
              </button>
              <button className="small" disabled={busy || (!summaryJa.trim() && !summary.trim())} onClick={() => void enhanceSummary()}>
                全体の説明をエンハンサーで詳しくする
              </button>
              <span className="muted small-text">エンハンサーは全体の説明だけに使います(枠まで通すと、枠が消えることがあるため:公式テンプレートの注意)。</span>
            </div>
            <LayoutEditor boxes={boxes} width={input.width} height={input.height} backdrop={backdrop} disabled={busy} onChange={setBoxes} />
            <div className="row" style={{ marginBottom: 0 }}>
              {stopOr("生成", !summaryJa.trim() && !summary.trim() && !boxes.length, () => void runLayout())}
              <label className="check">
                <input type="checkbox" checked={layoutCompare} disabled={busy} onChange={(e) => setLayoutCompare(e.target.checked)} />
                枠なし(全体の説明だけ)と同じ seed で並べる
              </label>
              {layoutResult && (
                <label className="check">
                  <input type="checkbox" checked={useBackdrop} onChange={(e) => setUseBackdrop(e.target.checked)} />
                  枠の下に、描いた画像を薄く出す
                </label>
              )}
            </div>
          </>
        )}

        {tab === "edit" && (
          <>
            <p className="muted small-text">元の画像と短い指示から、指示した所だけを描き直します(公式テンプレートの MOSS-Image: Image Edit LoRA と同じ設定:30ステップ、CFG 4)。</p>
            {lora === null && <p className="error">ComfyUI に Edit LoRA(moss_image_edit_lora_rank_64_bf16.safetensors、models/loras)がないため使えません。</p>}
            <div
              className={`drop${over ? " over" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const f = e.dataTransfer.files[0];
                if (f) void pick(f);
              }}
            >
              <label className="button-like">
                画像を選ぶ
                <input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy} onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />
              </label>
              <span className="muted small-text">{source ? `${source.name}(${source.size[0]}×${source.size[1]}、約1MPにして描きます)` : "ここに画像をドロップしても選べます"}</span>
            </div>
            {sourceUrl && !editResult && <img className="source-preview" src={sourceUrl} alt="元の画像" />}
            <label className="field">
              <span>指示(英語が確実です。直す所と、変えない所を書きます)</span>
              <textarea
                rows={3}
                className="en"
                value={instruction}
                disabled={busy}
                placeholder="例:Change only the jacket to a plain black wool coat. Keep the face, hair, pose and background unchanged."
                onChange={(e) => setInstruction(e.target.value)}
              />
            </label>
            <div className="row" style={{ marginBottom: 0 }}>
              {stopOr("編集する", !source || !lora || !instruction.trim(), () => void runEdit())}
              {editResult && editResult.images.length === 2 && (
                <button disabled={busy} onClick={() => void continueEdit(1)}>
                  編集後の画像を元にして続ける
                </button>
              )}
              {editResult && editResult.images.length > 2 && (
                <label className="field inline">
                  <span>続ける元</span>
                  <select value="" disabled={busy} onChange={(e) => e.target.value && void continueEdit(Number(e.target.value))}>
                    <option value="">編集後の画像を選ぶ</option>
                    {editResult.images.slice(1).map((im, i) => (
                      <option key={i} value={i + 1}>
                        {im.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </>
        )}

        {busy && job.status && <p className="running" style={{ marginBottom: 0 }}>{job.status}</p>}
        {job.error && <p className="error" style={{ marginBottom: 0 }}>{job.error}</p>}
      </section>

      {tab === "enhancer" && enhResult && <LabResults images={enhResult.images} columns={enhResult.pairs && enhResult.images.length > 1 ? 2 : undefined} caption={`seed ${enhResult.seed} · ${input.width}×${input.height} · ${enhResult.pairs ? "左:エンハンサーあり、右:なし" : "エンハンサーあり"}`} />}
      {tab === "layout" && layoutResult && (
        <>
          <LabResults images={layoutResult.images} columns={layoutResult.pairs && layoutResult.images.length > 1 ? 2 : undefined} caption={`seed ${layoutResult.seed} · ${input.width}×${input.height} · ${layoutResult.pairs ? "左:枠あり、右:枠なし" : "枠あり"}`} />
          <details className="prompt">
            <summary>枠ありで渡したプロンプト(MOSS-Image のレイアウトの JSON)</summary>
            <pre className="box">{(() => {
              try {
                return JSON.stringify(JSON.parse(layoutResult.prompt), null, 2);
              } catch {
                return layoutResult.prompt;
              }
            })()}</pre>
          </details>
        </>
      )}
      {tab === "edit" && editResult && <LabResults images={editResult.images} caption={`seed ${editResult.seed}`} />}
    </div>
  );
}
