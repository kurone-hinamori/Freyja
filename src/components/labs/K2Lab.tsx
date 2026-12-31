import { useEffect, useMemo, useRef, useState } from "react";
import { engineOf, runGraph, templateText, uploadImage } from "../../lib/comfy";
import { enhancerPrompt, enhancerText, K2_SYSTEM_START, K2_TEMPLATE, k2DrawSize, k2EnhanceGraph, k2Graph, type K2Variant, referenceName, withK2Affixes } from "../../lib/k2";
import { secondsText } from "../../lib/shots";
import { useLabJob } from "../../lib/useLabJob";
import type { LabProps } from "./index";
import { BatchSelect, batchImages, DEFAULT_LAB_INPUT, LabControls, type LabImage, type LabInput, LabResults, nextSeed } from "./LabParts";

/** 何と比べるか */
type Compare = "none" | "noEnh" | "noRef" | "plain";

interface Result {
  images: LabImage[];
  caption: string;
  groups: number;
  prompts: { label: string; text: string }[];
}

/** Krea 2 Turbo と ASTX K2-AniLume の専用ページ。公式のエンハンサーと参照画像を、あり・なしで同じ seed で並べて比べる */
export function K2Lab(props: LabProps) {
  const { settings, profile } = props;
  const job = useLabJob(settings, profile);
  const busy = job.busy;
  const [input, setInput] = useState<LabInput>({ ...DEFAULT_LAB_INPUT, batch: 2 });
  const [text, setText] = useState("");
  const [useEnh, setUseEnh] = useState(true);
  const [withRef, setWithRef] = useState(false);
  const [source, setSource] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [over, setOver] = useState(false);
  const [compare, setCompare] = useState<Compare>("noEnh");
  /** 描いている途中・描けなかったときに見せる、エンハンサーが書き直した文(描き終わったら result の側に出す) */
  const [draft, setDraft] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const sourceUrl = useMemo(() => (source ? URL.createObjectURL(new Blob([source.bytes as BlobPart])) : undefined), [source]);
  useEffect(() => () => void (sourceUrl && URL.revokeObjectURL(sourceUrl)), [sourceUrl]);

  const compareOk: Record<Compare, boolean> = { none: true, noEnh: useEnh, noRef: withRef, plain: useEnh && withRef };
  const compareNow: Compare = compareOk[compare] ? compare : "none";

  const pickFile = async (file: File) => {
    if (!/\.(png|jpe?g|webp)$/i.test(file.name)) {
      job.setError("参照画像は PNG・JPEG・WebP にしてください");
      return;
    }
    job.setError("");
    setSource({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  };

  const draw = () =>
    job.run(input.nsfw, async (c) => {
      const seed = nextSeed(input);
      setInput((i) => ({ ...i, seed }));
      setDraft("");
      const plain = withK2Affixes(text, profile);

      let enhanced = "";
      if (useEnh) {
        c.status("エンハンサーの指示を ComfyUI のテンプレートから読んでいます");
        const system = await templateText(settings, K2_TEMPLATE, K2_SYSTEM_START);
        await c.beforeImage();
        c.status("エンハンサーで文を詳しくしています");
        const out = await runGraph(settings, k2EnhanceGraph(c.files, enhancerPrompt(system, enhancerText(text, profile), input.nsfw), seed), c.signal, c.progress);
        const made = out.texts.enhancedText?.trim() ?? "";
        if (!made) throw new Error("エンハンサーから文を受け取れませんでした");
        enhanced = withK2Affixes(made, profile);
        setDraft(enhanced);
      }

      let reference: string | undefined;
      if (withRef && source) {
        // 中断した後に送らない(エンハンサーの答えを受け取る間に中断されることがある)
        if (c.signal.aborted) throw new DOMException("中断しました", "AbortError");
        c.status("参照画像を ComfyUI に送っています");
        reference = await uploadImage(settings, referenceName(source.name), source.bytes);
      }

      const variant = (id: string, enh: boolean, ref: boolean) => ({
        id,
        prompt: enh ? enhanced : plain,
        reference: ref,
        label: [enh && "エンハンサー", ref && "参照画像"].filter(Boolean).join("+") || "書いた文のまま",
      });
      const variants: (K2Variant & { label: string })[] = [variant("main", useEnh, withRef)];
      if (compareNow === "noEnh") variants.push(variant("cmp", false, withRef));
      if (compareNow === "noRef") variants.push(variant("cmp", useEnh, false));
      if (compareNow === "plain") variants.push(variant("cmp", false, false));

      await c.beforeImage();
      const request = { profile, files: c.files, sp: c.sp, seed, width: input.width, height: input.height, batch: input.batch, reference };
      const g = k2Graph(request, variants);
      const out = await runGraph(settings, g, c.signal, c.progress);
      if (variants.some((v) => !out.batches[`${v.id}Image`]?.length)) throw new Error("ComfyUI から画像を受け取れませんでした");
      const time = out.seconds === undefined ? "" : ` · ${secondsText(out.seconds)}`;
      const [dw, dh] = k2DrawSize(request);
      const size = `${input.width}×${input.height}`;
      const drawn = dw !== input.width || dh !== input.height ? `${dw}×${dh} で描いて ${size} に` : size;
      setDraft("");
      setResult({
        images: batchImages(variants.map((v) => ({ label: v.label, images: out.batches[`${v.id}Image`] }))),
        caption: `seed ${seed} · NSFW ${input.nsfw ? "ON" : "OFF"} · ${drawn} · ${c.sp.steps}ステップ · CFG ${c.sp.cfg}${time}`,
        groups: variants.length,
        prompts: variants.map((v) => ({ label: v.label, text: v.prompt })),
      });
    });

  return (
    <div className="page">
      <header className="page-head">
        <h2 className="grow">
          {profile.name}
          <span className="reading">{engineOf(profile.engine).label} の専用ページ</span>
        </h2>
        <button onClick={props.onOpenSettings}>このモデルの設定</button>
      </header>
      <p className="muted">
        Krea 2 の公式のエンハンサーと、参照画像の効き目を、同じ seed で並べて比べます。ファイルとステップ数、LoRA、前後に足す語句は、このモデルの設定を使います。
      </p>

      <section className="card">
        <LabControls value={input} onChange={setInput} disabled={busy} />
        <label className="field">
          <span>描きたい絵(日本語のまま書けます。絵に描く文字は "" で囲みます)</span>
          <textarea rows={4} value={text} disabled={busy} placeholder="例:夕暮れの港で、灯台を見上げるコート姿の30代の女性" onChange={(e) => setText(e.target.value)} />
        </label>

        <div className="lab-options">
          <label className="check">
            <input type="checkbox" checked={useEnh} disabled={busy} onChange={(e) => setUseEnh(e.target.checked)} />
            <span>
              <strong>エンハンサー</strong>
              <span className="muted small-text">
                テキストエンコーダー(Qwen3-VL)が、書いた文を詳しい英語に書き直してから描きます(Krea 2 の公式テンプレートと同じ指示と設定)。書いていない小物や光が足されることがあります。
              </span>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" checked={withRef} disabled={busy} onChange={(e) => setWithRef(e.target.checked)} />
            <span>
              <strong>参照画像(試験的)</strong>
              <span className="muted small-text">
                画像を文と一緒にテキストエンコーダーに見せ、色や雰囲気を寄せます。画風だけでなく写っている物や場所も混ざり、文が短いと、文に書いた場所より優先されることがあります。専用の LoRA を使う公式の画風参照とは別の、簡易な方法です。
              </span>
            </span>
          </label>
          {withRef && (
            <div
              className={`edit-source lab-sub${over && !busy ? " over" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(!busy);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const f = e.dataTransfer.files[0];
                if (f && !busy) void pickFile(f);
              }}
            >
              {sourceUrl && <img className="source-preview" src={sourceUrl} alt="参照画像" />}
              <button className="small" disabled={busy} onClick={() => fileRef.current?.click()}>
                {source ? "画像を替える" : "画像を選ぶ"}
              </button>
              <span className="muted small-text">{source ? source.name : "ここに画像をドロップしても選べます。"}</span>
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
            </div>
          )}
        </div>
        {!input.nsfw && !useEnh && (
          <p className="muted small-text">このモデルは否定のプロンプトが効かないため、エンハンサーを使わないときは、NSFW の OFF は働きません(書いた文のまま描きます)。</p>
        )}
        {!input.nsfw && useEnh && (compareNow === "noEnh" || compareNow === "plain") && (
          <p className="muted small-text">NSFW の OFF は、エンハンサーが書き直す文にだけ働きます。比べる「{compareNow === "plain" ? "書いた文のまま(どちらもなし)" : "エンハンサーなし"}」の絵は、書いた文のまま描きます。</p>
        )}

        <div className="row" style={{ marginBottom: 0 }}>
          <BatchSelect value={input.batch} disabled={busy} onChange={(batch) => setInput((i) => ({ ...i, batch }))} />
          {busy ? (
            <button className="primary big" onClick={job.stop}>
              中断
            </button>
          ) : (
            <button className="primary big" disabled={!text.trim() || (withRef && !source)} onClick={() => void draw()}>
              生成
            </button>
          )}
          <label className="field inline">
            <span>比べる</span>
            <select value={compareNow} disabled={busy} onChange={(e) => setCompare(e.target.value as Compare)}>
              <option value="none">比べない</option>
              <option value="noEnh" disabled={!compareOk.noEnh}>
                エンハンサーなし
              </option>
              <option value="noRef" disabled={!compareOk.noRef}>
                参照画像なし
              </option>
              <option value="plain" disabled={!compareOk.plain}>
                書いた文のまま(どちらもなし)
              </option>
            </select>
          </label>
          <span className="muted small-text">{compareNow === "none" ? `合計${input.batch}枚` : `2通り × ${input.batch}枚 = 合計${input.batch * 2}枚。比べる組は、同じ seed で並べて描きます。`}</span>
        </div>
        {busy && job.status && <p className="running" style={{ marginBottom: 0 }}>{job.status}</p>}
        {job.error && <p className="error" style={{ marginBottom: 0 }}>{job.error}</p>}
        {draft && (
          <details className="prompt" style={{ marginBottom: 0 }}>
            <summary>エンハンサーが書き直した文</summary>
            <pre className="box">{draft}</pre>
          </details>
        )}
      </section>

      {result && (
        <>
          <LabResults images={result.images} columns={result.groups > 1 ? result.groups : undefined} caption={result.caption} />
          <details className="prompt">
            <summary>渡したプロンプト</summary>
            {result.prompts.map((p) => (
              <div key={p.label} className="field">
                <span>{p.label}</span>
                <pre className="box">{p.text}</pre>
              </div>
            ))}
          </details>
        </>
      )}
    </div>
  );
}
