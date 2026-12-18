import { useEffect, useState } from "react";
import type { Run, RunSummary } from "../types";
import { deleteRun, listRuns, loadRun, openRunsFolder, runImageUrl } from "../lib/storage";
import { ResultGrid } from "./ResultGrid";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 保存した画像を読み込んで URL にする。画面を離れたら URL を片付ける */
function useRunImages(id: string, files: { profileId: string; image: string }[]) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const key = files.map((f) => f.image).join(",");
  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    void Promise.all(
      files.map(async (f) => {
        const url = await runImageUrl(id, f.image).catch(() => "");
        if (url) made.push(url);
        return [f.profileId, url] as const;
      }),
    ).then((list) => {
      if (alive) setUrls(Object.fromEntries(list.filter(([, u]) => u)));
      else made.forEach((u) => URL.revokeObjectURL(u));
    });
    return () => {
      alive = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, key]);
  return urls;
}

function RunTile({ run, onOpen }: { run: RunSummary; onOpen: () => void }) {
  const urls = useRunImages(run.id, run.images.slice(0, 4));
  return (
    <button className="tile" onClick={onOpen}>
      <div className="thumbs">
        {run.images.slice(0, 4).map((im) => (urls[im.profileId] ? <img key={im.profileId} src={urls[im.profileId]} alt={im.name} /> : <span key={im.profileId} />))}
      </div>
      <div className="meta">
        <div className="name clamp">{run.text || "(文章なし)"}</div>
        <div className="sub">
          {new Date(run.createdAt).toLocaleString("ja-JP")} · {run.count} モデル · seed {run.seed} · NSFW {run.nsfw ? "ON" : "OFF"}
        </div>
      </div>
    </button>
  );
}

function RunDetail(props: { id: string; onBack: () => void; onOpenInCompare: (run: Run) => void; canOpen: boolean }) {
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    loadRun(props.id).then(setRun, (e: unknown) => setError(message(e)));
  }, [props.id]);
  const files = (run?.results ?? []).filter((r) => r.image).map((r) => ({ profileId: r.profileId, image: r.image! }));
  const urls = useRunImages(props.id, files);

  const remove = async () => {
    if (!window.confirm("この比較を履歴から消しますか?(履歴のフォルダーの .trash に移します)")) return;
    await deleteRun(props.id);
    props.onBack();
  };

  return (
    <div className="page">
      <header className="page-head">
        <button onClick={props.onBack}>← 履歴</button>
        <h2 className="grow">比較の結果</h2>
        {run && (
          <button disabled={!props.canOpen} onClick={() => props.onOpenInCompare(structuredClone(run))} title="比較の画面で開くと、モデルごとに作り直せます">
            比較の画面で開く
          </button>
        )}
        <button onClick={() => void remove()}>削除</button>
      </header>
      {error && <p className="error">{error}</p>}
      {run && (
        <>
          <section className="card">
            <div className="pre">{run.text}</div>
          </section>
          <ResultGrid run={run} urls={urls} />
        </>
      )}
    </div>
  );
}

export function HistoryPage(props: { onOpenInCompare: (run: Run, urls: Record<string, string>) => void; busy: boolean }) {
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");

  const refresh = () => listRuns().then(setRuns, (e: unknown) => setError(message(e)));
  useEffect(() => {
    if (!open) void refresh();
  }, [open]);

  if (open) {
    return (
      <RunDetail
        id={open}
        canOpen={!props.busy}
        onBack={() => setOpen(null)}
        onOpenInCompare={(run) => {
          // 履歴の画面の URL は離れるときに片付けるので、比較の画面には新しく作って渡す
          void Promise.all(run.results.filter((r) => r.image).map(async (r) => [r.profileId, await runImageUrl(run.id, r.image!)] as const)).then((list) =>
            props.onOpenInCompare(run, Object.fromEntries(list)),
          );
        }}
      />
    );
  }

  const q = query.trim();
  const shown = (runs ?? []).filter((r) => !q || r.text.includes(q) || r.images.some((im) => im.name.includes(q)));

  return (
    <div className="page">
      <header className="page-head">
        <h2 className="grow">履歴</h2>
        <input className="search" placeholder="文章・モデルの名前で探す" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button onClick={() => void openRunsFolder()}>フォルダーを開く</button>
      </header>
      {error && <p className="error">{error}</p>}
      {runs && runs.length === 0 && <div className="empty">まだ比較していません。</div>}
      <div className="grid">
        {shown.map((r) => (
          <RunTile key={r.id} run={r} onOpen={() => setOpen(r.id)} />
        ))}
      </div>
    </div>
  );
}
