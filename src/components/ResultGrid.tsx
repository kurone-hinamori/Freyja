import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import type { Run, RunResult } from "../types";
import { loadRunFile } from "../lib/storage";
import { engineOf, PROMPT_STYLE_LABEL } from "../lib/comfy";

const STATUS_LABEL: Record<RunResult["status"], string> = {
  waiting: "待機中",
  running: "生成中",
  done: "完了",
  error: "失敗",
  aborted: "中断",
};

/** ファイル名に使えない文字を除く */
const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 60);

/** 比較の結果を並べる。画像を押すと大きく表示し、左右のキーで切り替える */
export function ResultGrid(props: {
  run: Run;
  urls: Record<string, string>;
  /** 生成中のときの状態 */
  status?: string;
  busy?: boolean;
  /** 1つだけ作り直す(登録が消えたモデルは undefined) */
  onRetry?: (profileId: string) => void;
  canRetry?: (profileId: string) => boolean;
}) {
  const { run, urls } = props;
  const [cols, setCols] = useState(0);
  const [zoom, setZoom] = useState<number | null>(null);
  const [showPrompt, setShowPrompt] = useState(false);
  const [saved, setSaved] = useState("");
  const shown = run.results.filter((r) => urls[r.profileId]);

  useEffect(() => {
    if (zoom === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoom(null);
      if (e.key === "ArrowRight") setZoom((z) => (z === null ? z : (z + 1) % shown.length));
      if (e.key === "ArrowLeft") setZoom((z) => (z === null ? z : (z - 1 + shown.length) % shown.length));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom, shown.length]);

  const saveImage = async (r: RunResult) => {
    if (!r.image) return;
    const path = await save({ defaultPath: `${safeName(r.name)}_seed${run.seed}.png`, filters: [{ name: "PNG 画像", extensions: ["png"] }] });
    if (!path) return;
    await writeFile(path, await loadRunFile(run.id, r.image));
    setSaved(`保存しました:${path}`);
  };

  const done = run.results.filter((r) => r.status === "done").length;
  const style = cols ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` } : undefined;
  const current = zoom !== null ? shown[zoom] : undefined;

  return (
    <section>
      <div className="row results-head">
        <h3 style={{ margin: 0 }}>
          結果 {done}/{run.results.length}
        </h3>
        <span className="muted small-text">
          seed {run.seed} · {run.width}×{run.height} · NSFW {run.nsfw ? "ON" : "OFF"} · {new Date(run.createdAt).toLocaleString("ja-JP")}
        </span>
        <span className="grow" />
        <label className="check">
          <input type="checkbox" checked={showPrompt} onChange={(e) => setShowPrompt(e.target.checked)} />
          プロンプトも表示
        </label>
        <select className="auto" value={cols} onChange={(e) => setCols(Number(e.target.value))}>
          <option value={0}>列:自動</option>
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <option key={n} value={n}>
              列:{n}
            </option>
          ))}
        </select>
      </div>
      {props.busy && props.status && <p className="running">{props.status}</p>}
      {saved && <p className="muted small-text">{saved}</p>}
      <div className="results" style={style}>
        {run.results.map((r) => {
          const url = urls[r.profileId];
          const canRetry = props.onRetry && (props.canRetry?.(r.profileId) ?? true);
          return (
            <figure key={r.profileId} className={`result is-${r.status}`}>
              <div className="result-image">
                {url ? (
                  <img src={url} alt={r.name} onClick={() => setZoom(shown.indexOf(r))} />
                ) : r.status === "running" ? (
                  <div className="spinner" />
                ) : (
                  <span className="muted small-text">{STATUS_LABEL[r.status]}</span>
                )}
              </div>
              <figcaption>
                <div className="row tight">
                  <strong className="grow ellipsis">{r.name}</strong>
                  {r.status !== "done" && <span className={`badge ${r.status}`}>{STATUS_LABEL[r.status]}</span>}
                  {r.seconds !== undefined && <span className="muted small-text">{r.seconds}秒</span>}
                </div>
                <div className="muted small-text">{engineOf(r.engine).label}</div>
                {r.detail && <div className="muted small-text">{r.detail}</div>}
                {r.error && <div className="error small-text">{r.error}</div>}
                {showPrompt && (
                  <div className="prompt-text">
                    {r.prompt}
                    {r.negative && <div className="muted">否定:{r.negative}</div>}
                  </div>
                )}
                <div className="row tight">
                  {r.image && (
                    <button className="small" onClick={() => void saveImage(r)}>
                      画像を保存
                    </button>
                  )}
                  {canRetry && (r.status === "error" || r.status === "aborted" || r.status === "done") && (
                    <button className="small" disabled={props.busy} onClick={() => props.onRetry!(r.profileId)}>
                      作り直す
                    </button>
                  )}
                </div>
              </figcaption>
            </figure>
          );
        })}
      </div>
      {Object.keys(run.prompts).length > 0 && (
        <details className="prompt">
          <summary>この比較で使ったプロンプト</summary>
          {Object.entries(run.prompts).map(([k, v]) => (
            <div key={k} className="field">
              <span>{PROMPT_STYLE_LABEL[k as keyof typeof PROMPT_STYLE_LABEL]}</span>
              <pre className="box">{v}</pre>
            </div>
          ))}
        </details>
      )}
      {current && zoom !== null && (
        <div className="zoom" onClick={() => setZoom(null)}>
          <div className="zoom-body" onClick={(e) => e.stopPropagation()}>
            <div className="row tight">
              <button onClick={() => setZoom((zoom - 1 + shown.length) % shown.length)}>←</button>
              <strong className="grow" style={{ textAlign: "center" }}>
                {current.name}({zoom + 1}/{shown.length})
              </strong>
              <button onClick={() => setZoom((zoom + 1) % shown.length)}>→</button>
              <button onClick={() => setZoom(null)}>閉じる</button>
            </div>
            <img src={urls[current.profileId]} alt={current.name} />
            {current.detail && <div className="muted small-text">{current.detail}</div>}
          </div>
        </div>
      )}
    </section>
  );
}
