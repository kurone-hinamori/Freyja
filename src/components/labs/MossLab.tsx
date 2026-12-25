import { useEffect, useMemo, useRef, useState } from "react";
import type { ModelProfile, Settings } from "../../types";
import { comfyLoraList, runGraph, templateText, uploadImage } from "../../lib/comfy";
import { editGraph, editSize, enhanceOnlyGraph, type LayoutBox, layoutPrompt, mossDrawSize, staleBox, UPSAMPLER_START, UPSAMPLER_TEMPLATE, variantsGraph } from "../../lib/moss";
import { translateTexts } from "../../lib/prompts";
import { useLabJob } from "../../lib/useLabJob";
import { BatchSelect, batchImages, DEFAULT_LAB_INPUT, LabControls, type LabImage, type LabInput, LabResults, nextSeed } from "./LabParts";
import { LayoutEditor } from "./LayoutEditor";

/** 何と比べるか */
type Compare = "none" | "noEnh" | "noBox" | "plain";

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

/** PNG などのバイト列の URL(使い終わったら片付ける) */
function useBlobUrl(bytes: Uint8Array | undefined) {
  const url = useMemo(() => (bytes ? URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/png" })) : undefined), [bytes]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  return url;
}

interface DrawResult {
  images: LabImage[];
  seed: number;
  width: number;
  height: number;
  /** 比べる組の数(横に並べる列の数) */
  groups: number;
  enhanced?: string;
  layout?: string;
}

/**
 * MOSS-Image の専用ページ。描く(エンハンサー・枠は足していく)→ 結果の画像を直す(Edit LoRA)を1ページで試す
 */
export function MossLab(props: { settings: Settings; profile: ModelProfile; onOpenSettings: () => void }) {
  const { settings, profile } = props;
  const job = useLabJob(settings, profile);
  const [running, setRunning] = useState<"draw" | "edit" | "">("");
  const [input, setInput] = useState<LabInput>(DEFAULT_LAB_INPUT);
  const setSeed = (seed: number) => setInput((i) => ({ ...i, seed }));
  const busy = job.busy;

  // ---------------------------------------------------------------- 描く
  const [text, setText] = useState("");
  const [useEnh, setUseEnh] = useState(true);
  const [useBoxes, setUseBoxes] = useState(false);
  const [compare, setCompare] = useState<Compare>("noEnh");
  /** 枠を使うときの全体の説明(英語。日本語の text から訳す) */
  const [summary, setSummary] = useState("");
  const [summaryFrom, setSummaryFrom] = useState("");
  const [boxes, setBoxes] = useState<LayoutBox[]>([]);
  const [useBackdrop, setUseBackdrop] = useState(true);
  const [result, setResult] = useState<DrawResult | null>(null);
  const summaryStale = useBoxes && !!text.trim() && text !== summaryFrom;

  const compareOk: Record<Compare, boolean> = { none: true, noEnh: useEnh, noBox: useBoxes, plain: useEnh || useBoxes };
  const compareNow: Compare = compareOk[compare] ? compare : "none";
  const mainLabel = [useEnh && "エンハンサー", useBoxes && "枠"].filter(Boolean).join("+") || "書いた文のまま";

  /** 枠を使うときに、直した日本語を英語に訳す(全体の説明と枠の説明) */
  const translateStale = async (needSummary: boolean, signal: AbortSignal, status: (t: string) => void): Promise<{ summary: string; boxes: LayoutBox[] }> => {
    const texts: Record<string, string> = {};
    if (needSummary && text.trim() && (summaryStale || !summary.trim())) texts.summary = text;
    for (const b of boxes) if (staleBox(b) || (!b.caption.trim() && b.captionJa.trim())) texts[b.id] = b.captionJa;
    if (!Object.keys(texts).length) return { summary, boxes };
    status("日本語の説明を英語に訳しています(Ollama)");
    const en = await translateTexts(settings, texts, input.nsfw, signal);
    const nextSummary = "summary" in texts ? en.summary : summary;
    const nextBoxes = boxes.map((b) => (b.id in en ? { ...b, caption: en[b.id], captionFrom: b.captionJa } : b));
    if ("summary" in texts) {
      setSummary(nextSummary);
      setSummaryFrom(text);
    }
    setBoxes(nextBoxes);
    return { summary: nextSummary, boxes: nextBoxes };
  };

  const translateOnly = () =>
    job.run(input.nsfw, async (c) => {
      setRunning("draw");
      await translateStale(true, c.signal, c.status);
    });

  const draw = () =>
    job.run(input.nsfw, async (c) => {
      setRunning("draw");
      const cmp = compareNow;
      const seed = nextSeed(input);
      setSeed(seed);
      // 枠を使い、エンハンサーを通さない文が要るときは、全体の説明を英語にする
      const needSummary = useBoxes && (!useEnh || cmp === "noEnh");
      const t = useBoxes ? await translateStale(needSummary, c.signal, c.status) : { summary, boxes };
      if (!text.trim() && !(useBoxes && t.boxes.length)) throw new Error("描きたい絵を書いてください");

      let enhanced = "";
      if (useEnh && text.trim()) {
        c.status("エンハンサーのシステムプロンプトを ComfyUI のテンプレートから読んでいます");
        const system = await upsamplerPrompt(settings);
        await c.beforeImage();
        c.status("エンハンサーで説明を詳しくしています");
        const out = await runGraph(settings, enhanceOnlyGraph(c.files, text, system, seed), c.signal, c.progress);
        enhanced = out.texts.upsamplerText?.trim() ?? "";
        if (!enhanced) throw new Error("エンハンサーから文を受け取れませんでした");
      }

      const [dw, dh] = mossDrawSize(input.width, input.height);
      const withBoxes = (base: string) => layoutPrompt(base, t.boxes, dw, dh);
      const plainBase = useBoxes ? t.summary || text : text;
      const enhBase = enhanced || plainBase;
      const variants: { id: string; label: string; prompt: string; note: string }[] = [];
      variants.push({ id: "main", label: mainLabel, prompt: useBoxes ? withBoxes(enhBase) : enhBase, note: enhBase });
      if (cmp === "noEnh") variants.push({ id: "cmp", label: useBoxes ? "エンハンサーなし(枠あり)" : "エンハンサーなし", prompt: useBoxes ? withBoxes(plainBase) : plainBase, note: plainBase });
      if (cmp === "noBox") variants.push({ id: "cmp", label: useEnh ? "枠なし(エンハンサーあり)" : "枠なし", prompt: useEnh ? enhBase : text, note: useEnh ? enhBase : text });
      if (cmp === "plain") variants.push({ id: "cmp", label: "書いた文のまま", prompt: text, note: text });

      await c.beforeImage();
      const g = variantsGraph({ files: c.files, sp: c.sp, seed, width: input.width, height: input.height, negative: c.negative, batch: input.batch, loras: profile.loras }, variants);
      const out = await runGraph(settings, g, c.signal, c.progress);
      setResult({
        images: batchImages(variants.map((v) => ({ label: v.label, images: out.batches[`${v.id}Image`], note: v.note }))),
        seed,
        width: input.width,
        height: input.height,
        groups: variants.length,
        enhanced: enhanced || undefined,
        layout: useBoxes ? variants[0].prompt : undefined,
      });
    });

  const backdrop = useBlobUrl(useBoxes && useBackdrop ? result?.images[0]?.png : undefined);

  // ---------------------------------------------------------------- 直す(Edit LoRA)
  const [lora, setLora] = useState<string | null | undefined>(undefined);
  const [source, setSource] = useState<{ name: string; bytes: Uint8Array; size: [number, number] } | null>(null);
  const [instruction, setInstruction] = useState("");
  const [edits, setEdits] = useState<{ images: LabImage[]; seed: number } | null>(null);
  const [over, setOver] = useState(false);
  const editRef = useRef<HTMLElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const sourceUrl = useBlobUrl(source?.bytes);

  useEffect(() => {
    if (!source || lora !== undefined) return;
    void comfyLoraList(settings).then((list) => setLora(list.find((m) => m.startsWith("moss_image_edit")) ?? null));
  }, [source, lora, settings]);

  const startEdit = async (name: string, bytes: Uint8Array) => {
    try {
      setSource({ name, bytes, size: await imageSize(bytes) });
      setEdits(null);
      requestAnimationFrame(() => editRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (e) {
      job.setError(e instanceof Error ? e.message : String(e));
    }
  };
  const pickFile = async (file: File) => startEdit(file.name, new Uint8Array(await file.arrayBuffer()));

  const runEdit = () =>
    job.run(input.nsfw, async (c) => {
      if (!source || !lora) return;
      setRunning("edit");
      const seed = nextSeed(input);
      setSeed(seed);
      c.status("元の画像を ComfyUI に送っています");
      const ext = /\.(png|jpe?g|webp)$/i.exec(source.name)?.[0] ?? ".png";
      const name = await uploadImage(settings, `edit_source${ext}`, source.bytes);
      await c.beforeImage();
      const size = editSize(...source.size);
      const out = await runGraph(settings, editGraph({ files: c.files, seed, negative: c.negative, batch: input.batch }, name, size, instruction, lora), c.signal, c.progress);
      if (!out.batches.editImage?.length) throw new Error("ComfyUI から画像を受け取れませんでした");
      setEdits({ images: batchImages([{ label: "編集後", images: out.batches.editImage, note: instruction }]), seed });
    });

  // ---------------------------------------------------------------- 画面
  const runButton = (label: string, disabled: boolean, run: () => void) => (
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
    </>
  );
  const statusLine = (kind: "draw" | "edit") =>
    running === kind && (
      <>
        {busy && job.status && <p className="running" style={{ marginBottom: 0 }}>{job.status}</p>}
        {job.error && <p className="error" style={{ marginBottom: 0 }}>{job.error}</p>}
      </>
    );

  return (
    <div className="page">
      <header className="page-head">
        <h2 className="grow">
          {profile.name}
          <span className="reading">MOSS-Image の専用ページ</span>
        </h2>
        <button disabled={busy} onClick={() => fileRef.current?.click()}>
          画像を読み込んで編集
        </button>
        <button onClick={props.onOpenSettings}>このモデルの設定</button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void pickFile(f);
          }}
        />
      </header>
      <p className="muted">
        描いて、結果の画像をそのまま直せます。エンハンサーと枠(BBOX)は、チェックで足していきます。ファイルとステップ数などは、このモデルの設定を使います。ワークフローは ComfyUI の公式テンプレートと同じ設定です。
      </p>

      <section className="card">
        <LabControls value={input} onChange={setInput} disabled={busy} />
        {useBoxes ? (
          <div className="art-bilingual">
            <label className="field">
              <span>描きたい絵・全体の説明(日本語)</span>
              <textarea rows={4} value={text} disabled={busy} placeholder="例:夕暮れの港町を描いたアニメ調のポスター" onChange={(e) => setText(e.target.value)} />
            </label>
            <label className="field">
              <span>英語(エンハンサーを通さずに枠と描くときに使います)</span>
              <textarea
                rows={4}
                className={`en${summaryStale ? " art-stale" : ""}`}
                value={summary}
                disabled={busy}
                onChange={(e) => {
                  setSummary(e.target.value);
                  setSummaryFrom(text);
                }}
              />
            </label>
          </div>
        ) : (
          <label className="field">
            <span>描きたい絵(日本語のまま書けます。「」で囲んだ文字は、原文のまま絵に描かれます)</span>
            <textarea rows={4} value={text} disabled={busy} placeholder="例:雨の夜の路地裏で、傘をさした猫耳の少女。看板に「喫茶 もりのね」" onChange={(e) => setText(e.target.value)} />
          </label>
        )}

        <div className="lab-options">
          <label className="check">
            <input type="checkbox" checked={useEnh} disabled={busy} onChange={(e) => setUseEnh(e.target.checked)} />
            <span>
              <strong>エンハンサー</strong>
              <span className="muted small-text">
                MOSS-Image のテキストエンコーダー(Qwen3.5)が、書いた文を詳しい英語のキャプションに書き直してから描きます。枠を使うときも、詳しくするのは全体の説明だけです(枠まで通すと枠が消えることがある、と公式テンプレートに注意があるため)。
              </span>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" checked={useBoxes} disabled={busy} onChange={(e) => setUseBoxes(e.target.checked)} />
            <span>
              <strong>枠(BBOX)</strong>
              <span className="muted small-text">人物・物・文字の枠を置いて、その位置に描かせます(Notos の表紙と同じ作り方)。枠の日本語の説明は、生成のときに Ollama で英語に訳します。</span>
            </span>
          </label>
        </div>

        {useBoxes && (
          <>
            <LayoutEditor boxes={boxes} width={input.width} height={input.height} backdrop={backdrop} disabled={busy} onChange={setBoxes} />
            <div className="row">
              <button className="small" disabled={busy || (!summaryStale && !boxes.some(staleBox) && !(text.trim() && !summary.trim()))} onClick={() => void translateOnly()}>
                英語に訳す(Ollama)
              </button>
              {result && (
                <label className="check">
                  <input type="checkbox" checked={useBackdrop} onChange={(e) => setUseBackdrop(e.target.checked)} />
                  枠の下に、描いた画像を薄く出す
                </label>
              )}
            </div>
          </>
        )}

        <div className="row" style={{ marginBottom: 0 }}>
          {runButton("生成", !text.trim() && !(useBoxes && boxes.length), () => void draw())}
          <label className="field inline">
            <span>比べる</span>
            <select value={compareNow} disabled={busy} onChange={(e) => setCompare(e.target.value as Compare)}>
              <option value="none">比べない</option>
              <option value="noEnh" disabled={!compareOk.noEnh}>
                エンハンサーなし
              </option>
              <option value="noBox" disabled={!compareOk.noBox}>
                枠なし
              </option>
              <option value="plain" disabled={!compareOk.plain}>
                書いた文のまま(どちらもなし)
              </option>
            </select>
          </label>
          <span className="muted small-text">比べる組は、同じ seed で並べて描きます。</span>
        </div>
        {statusLine("draw")}
      </section>

      {result && (
        <>
          <LabResults
            images={result.images}
            columns={result.groups > 1 ? result.groups : undefined}
            caption={`seed ${result.seed} · ${result.width}×${result.height}${result.groups > 1 ? ` · 左から ${result.images.slice(0, result.groups).map((im) => im.label.replace(/ #\d+$/, "")).join("、")}` : ""}`}
            actions={(im) => (
              <button className="small" disabled={busy} onClick={() => void startEdit(`${im.label}.png`, im.png)}>
                この画像を編集
              </button>
            )}
          />
          {(result.enhanced || result.layout) && (
            <details className="prompt">
              <summary>渡したプロンプト</summary>
              {result.enhanced && (
                <>
                  <p className="muted small-text">エンハンサーが書き直した文</p>
                  <pre className="box">{result.enhanced}</pre>
                </>
              )}
              {result.layout && (
                <>
                  <p className="muted small-text">枠ありで渡したプロンプト(MOSS-Image のレイアウトの JSON)</p>
                  <pre className="box">{(() => {
                    try {
                      return JSON.stringify(JSON.parse(result.layout), null, 2);
                    } catch {
                      return result.layout;
                    }
                  })()}</pre>
                </>
              )}
            </details>
          )}
        </>
      )}

      {source && (
        <section className="card" ref={editRef}>
          <div className="row">
            <h3 className="grow" style={{ margin: 0 }}>
              画像を直す(Edit LoRA)
            </h3>
            <button
              className="small"
              disabled={busy}
              onClick={() => {
                setSource(null);
                setEdits(null);
              }}
            >
              編集をやめる
            </button>
          </div>
          <p className="muted small-text">元の画像と短い指示から、指示した所だけを描き直します(公式テンプレートの MOSS-Image: Image Edit LoRA と同じ設定:30ステップ、CFG 4)。</p>
          {lora === null && <p className="error">ComfyUI に Edit LoRA(moss_image_edit_lora_rank_64_bf16.safetensors、models/loras)がないため使えません。</p>}
          <div
            className={`edit-source${over ? " over" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              const f = e.dataTransfer.files[0];
              if (f) void pickFile(f);
            }}
          >
            {sourceUrl && <img className="source-preview" src={sourceUrl} alt="元の画像" />}
            <span className="muted small-text">
              元の画像:{source.name}({source.size[0]}×{source.size[1]}、約1MPにして描きます)。別の画像をここにドロップしても替えられます。
            </span>
          </div>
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
            {runButton("編集する", !lora || !instruction.trim(), () => void runEdit())}
          </div>
          {statusLine("edit")}
        </section>
      )}

      {source && edits && (
        <LabResults
          images={edits.images}
          caption={`編集 · seed ${edits.seed}`}
          actions={(im) => (
            <button className="small" disabled={busy} onClick={() => void startEdit(`${im.label}.png`, im.png)}>
              これを元に続ける
            </button>
          )}
        />
      )}
    </div>
  );
}
