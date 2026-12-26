import { useEffect, useState } from "react";
import { animaGraph, fitsTurbo, isTurbo, MAX_ARTISTS, parseArtists, TURBO_NEED, TURBO_PREFIX, TURBO_STEPS, turboSampling, withArtist } from "../../lib/anima";
import { comfyLoraList, engineOf, progressText, runGraph, type Sampling } from "../../lib/comfy";
import { makePrompts, withAffixes } from "../../lib/prompts";
import { secondsText } from "../../lib/shots";
import { useLabJob } from "../../lib/useLabJob";
import type { LabProps } from "./index";
import { BatchSelect, batchImages, DEFAULT_LAB_INPUT, LabControls, type LabImage, type LabInput, LabResults, nextSeed } from "./LabParts";

interface Variant {
  label: string;
  artist: string;
  turbo: boolean;
}

interface Result {
  images: LabImage[];
  caption: string;
  columns: number;
  prompt: string;
}

/** Anima の専用ページ。Turbo LoRA のあり・なし(2.9B だけ)と、画家タグごとの画風を、同じ seed で並べて比べる */
export function AnimaLab(props: LabProps) {
  const { settings, profile } = props;
  const job = useLabJob(settings, profile);
  const busy = job.busy;
  const def = engineOf(profile.engine);
  const hasTurbo = fitsTurbo(profile);
  const [input, setInput] = useState<LabInput>(DEFAULT_LAB_INPUT);

  const [text, setText] = useState("");
  const [prompt, setPrompt] = useState("");
  /** prompt のもとにした文章と NSFW。変わったら作り直す */
  const [promptFrom, setPromptFrom] = useState<{ text: string; nsfw: boolean } | null>(null);
  const stale = !!text.trim() && (!prompt.trim() || promptFrom?.text !== text || promptFrom.nsfw !== input.nsfw);

  const [turboOn, setTurbo] = useState(() => !!profile.loras?.some(isTurbo));
  // 開いたまま設定で 2.9B 以外のファイルに変えることもある
  const turbo = hasTurbo && turboOn;
  const [turboSteps, setTurboSteps] = useState<number>(6);
  const [turboCompare, setTurboCompare] = useState(true);
  const [useArtists, setUseArtists] = useState(!hasTurbo);
  const [artistText, setArtistText] = useState("");
  const [plainArtist, setPlainArtist] = useState(true);
  /** Turbo LoRA のファイル(null は ComfyUI にない、undefined はまだ調べていない) */
  const [lora, setLora] = useState<string | null | undefined>(undefined);
  const [result, setResult] = useState<Result | null>(null);

  const findLora = async () => {
    const list = await comfyLoraList(settings);
    const found = list.find((m) => m.startsWith(TURBO_PREFIX)) ?? null;
    // 一覧が空なのは、つながらないときもあるため、ないとは決めつけない(生成のときに改めて調べる)
    setLora(list.length ? found : undefined);
    return found;
  };
  useEffect(() => {
    if (turbo) void findLora();
  }, [turbo, settings.comfyUrl]);

  const artists = useArtists ? parseArtists(artistText) : [];
  const tooMany = artists.length > MAX_ARTISTS;
  const artistList = artists.length ? [...(plainArtist ? [""] : []), ...artists] : [""];
  const turboList = turbo ? (turboCompare ? [false, true] : [true]) : [false];
  const variants: Variant[] = artistList.flatMap((artist) =>
    turboList.map((t) => ({
      artist,
      turbo: t,
      label: [artists.length ? artist || "画家なし" : "", turbo ? (t ? "Turbo" : "通常") : ""].filter(Boolean).join(" · ") || profile.name,
    })),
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
      const loraName = turbo ? await findLora() : null;
      if (turbo && !loraName) throw new Error(`ComfyUI に Turbo LoRA がありません:${TURBO_NEED}`);
      const base = withAffixes(await preparePrompt(c.signal, c.status), profile);
      if (!base) throw new Error("描きたい絵を書いてください");
      const seed = nextSeed(input);
      setInput((i) => ({ ...i, seed }));
      await c.beforeImage();

      // モデルの設定が Turbo のときは、「通常」の描き方を種類の既定値に戻す
      const own = profile.loras ?? [];
      const others = own.filter((l) => !isTurbo(l));
      const normal: Sampling = own.some(isTurbo) ? def.sampling! : c.sp;

      const groups: { label: string; images?: Uint8Array[]; note: string }[] = [];
      for (const [i, v] of variants.entries()) {
        const step = `${i + 1}/${variants.length} ${v.label}`;
        c.status(step);
        const sp: Sampling = v.turbo ? turboSampling(turboSteps) : normal;
        const g = animaGraph({
          profile,
          files: c.files,
          prompt: withArtist(base, v.artist),
          negative: c.negative,
          seed,
          width: input.width,
          height: input.height,
          batch: input.batch,
          sp,
          loras: v.turbo ? [...others, { name: loraName!, strength: 1 }] : others,
        });
        const out = await runGraph(settings, g, c.signal, (p) => c.status(`${step}:${progressText(p)}`));
        if (!out.batches.image?.length) throw new Error("ComfyUI から画像を受け取れませんでした");
        groups.push({
          label: v.label,
          images: out.batches.image,
          note: `${sp.steps}ステップ · CFG ${sp.cfg} · ${sp.sampler}/${sp.scheduler}${out.seconds === undefined ? "" : ` · ${secondsText(out.seconds)}`}`,
        });
        // 1つの条件が終わるたびに出す(中断しても、できた分は残る)
        setResult({
          images: batchImages(groups),
          caption: `seed ${seed} · ${input.width}×${input.height} · NSFW ${input.nsfw ? "ON" : "OFF"}`,
          columns: groups.length > 1 ? Math.min(groups.length, 5) : Math.min(input.batch, 4),
          prompt: base,
        });
      }
    });

  const total = variants.length * input.batch;

  return (
    <div className="page">
      <header className="page-head">
        <h2 className="grow">
          {profile.name}
          <span className="reading">{def.label} の専用ページ</span>
        </h2>
        <button onClick={props.onOpenSettings}>このモデルの設定</button>
      </header>
      <p className="muted">
        {hasTurbo
          ? "Turbo LoRA のあり・なしと、画家タグごとの画風を、同じ seed で並べて比べます。両方を同時にも使えます。ファイルと通常のステップ数などは、このモデルの設定を使います。"
          : "画家タグごとの画風を、同じ seed で並べて比べます。ファイルとステップ数などは、このモデルの設定を使います。"}
      </p>

      <section className="card">
        <LabControls value={input} onChange={setInput} disabled={busy} />
        <div className="art-bilingual">
          <label className="field">
            <span>描きたい絵(日本語)</span>
            <textarea rows={5} value={text} disabled={busy} placeholder="例:雨の夜の路地裏で、傘をさした猫耳の少女" onChange={(e) => setText(e.target.value)} />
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
          {hasTurbo && (
            <label className="check">
              <input type="checkbox" checked={turbo} disabled={busy} onChange={(e) => setTurbo(e.target.checked)} />
              <span>
                <strong>Turbo LoRA</strong>
                <span className="muted small-text">4〜8ステップで速く描きます(CFG 1、euler / simple)。CFG 1 では否定のプロンプトが効かないため、NSFW が OFF でも、抑えるのはプロンプトの内容だけになります。</span>
              </span>
            </label>
          )}
          {turbo && (
            <div className="row lab-sub">
              <label className="field inline">
                <span>ステップ</span>
                <select value={turboSteps} disabled={busy} onChange={(e) => setTurboSteps(Number(e.target.value))}>
                  {TURBO_STEPS.map((n) => (
                    <option key={n} value={n}>
                      {n}
                      {n === 4 ? "(速さ優先)" : n === 6 ? "(推奨)" : "(細部優先)"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="check">
                <input type="checkbox" checked={turboCompare} disabled={busy} onChange={(e) => setTurboCompare(e.target.checked)} />
                Turbo なし(通常)と並べる
              </label>
            </div>
          )}
          {turbo && lora === null && <p className="error lab-sub">ComfyUI に Turbo LoRA がありません:{TURBO_NEED}</p>}
          <label className="check">
            <input type="checkbox" checked={useArtists} disabled={busy} onChange={(e) => setUseArtists(e.target.checked)} />
            <span>
              <strong>画家タグ</strong>
              <span className="muted small-text">プロンプトの先頭に「@画家名」を足して、画風の違いを比べます。学習していない名前では、画風はあまり変わりません。</span>
            </span>
          </label>
          {useArtists && (
            <div className="lab-sub">
              <label className="field">
                <span>画家(1行に1人、{MAX_ARTISTS}人まで。@ は省けます)</span>
                <textarea rows={4} className="en" value={artistText} disabled={busy} placeholder={"mika pikazo\nredjuice\nhuke"} onChange={(e) => setArtistText(e.target.value)} />
              </label>
              <label className="check">
                <input type="checkbox" checked={plainArtist} disabled={busy} onChange={(e) => setPlainArtist(e.target.checked)} />
                画家なしとも並べる
              </label>
              {tooMany && <p className="error">画家は{MAX_ARTISTS}人までにしてください(いま{artists.length}人)。</p>}
            </div>
          )}
        </div>

        <div className="row" style={{ marginBottom: 0 }}>
          <BatchSelect value={input.batch} disabled={busy} onChange={(batch) => setInput((i) => ({ ...i, batch }))} />
          {busy ? (
            <button className="primary big" onClick={job.stop}>
              中断
            </button>
          ) : (
            <button className="primary big" disabled={(!text.trim() && !prompt.trim()) || tooMany || (useArtists && !artists.length)} onClick={() => void draw()}>
              生成
            </button>
          )}
          <span className="muted small-text">{variants.length > 1 ? `${variants.length}通り × ${input.batch}枚 = 合計${total}枚` : `合計${total}枚`}</span>
        </div>
        {busy && job.status && <p className="running" style={{ marginBottom: 0 }}>{job.status}</p>}
        {job.error && <p className="error" style={{ marginBottom: 0 }}>{job.error}</p>}
      </section>

      {result && (
        <>
          <LabResults images={result.images} columns={result.columns} caption={result.caption} />
          <details className="prompt">
            <summary>渡したプロンプト(画家タグを足す前)</summary>
            <pre className="box">{result.prompt}</pre>
          </details>
        </>
      )}
    </div>
  );
}
