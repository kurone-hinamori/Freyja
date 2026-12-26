import { useState } from "react";
import { ImageZoom } from "./ImageZoom";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import type { Run, RunResult, Shot } from "../types";
import { countOf, secondsText, shotsOf, timingOf } from "../lib/shots";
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

/** 時間。2枚以上なら、読み込みを含まない2枚目以降の平均を目立たせる */
function TimeText({ shots, count }: { shots: Shot[]; count: number }) {
  const t = timingOf(shots);
  if (count < 2) return t.first === undefined ? null : <div className="muted small-text">{secondsText(t.first)}(モデルの読み込みを含むことがあります)</div>;
  return (
    <div className="small-text">
      {t.rest !== undefined && (
        <strong>
          2枚目以降 {t.restCount > 1 ? "平均 " : ""}
          {secondsText(Math.round(t.rest * 10) / 10)}
        </strong>
      )}
      {t.first !== undefined && (
        <span className="muted">
          {t.rest !== undefined && " · "}1枚目 {secondsText(t.first)}(読み込みを含む)
        </span>
      )}
    </div>
  );
}

/** 比較の結果を並べる。画像を押すと大きく表示し、左右のキーで切り替える */
export function ResultGrid(props: {
  run: Run;
  /** 画像のファイル名ごとの URL */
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
  /** 大きく表示しているモデル(何枚目かを変えても、同じモデルのままにする) */
  const [zoom, setZoom] = useState<string | null>(null);
  const [showPrompt, setShowPrompt] = useState(false);
  const [saved, setSaved] = useState("");
  /** 何枚目を見ているか(すべてのモデルで同じ番号=同じ seed をそろえて見せる) */
  const [picked, setPicked] = useState(0);
  const count = countOf(run);
  const nth = Math.min(picked, count - 1);
  const shotOf = (r: RunResult): Shot | undefined => shotsOf(run, r)[nth];
  const urlOf = (s: Shot | undefined) => (s?.image ? urls[s.image] : undefined);
  const shown = run.results.filter((r) => urlOf(shotOf(r)));
  const zoomIndex = shown.findIndex((r) => r.profileId === zoom);
  /** 大きく表示しているモデルで、画像がある次(前)の枚数に移る */
  const moveShot = (step: 1 | -1) => {
    const shots = shotsOf(run, shown[zoomIndex]);
    for (let i = 1; i < count; i++) {
      const next = (nth + step * i + count * i) % count;
      if (urlOf(shots[next])) return setPicked(next);
    }
  };

  const saveImage = async (r: RunResult) => {
    const shot = shotOf(r);
    if (!shot?.image) return;
    const path = await save({ defaultPath: `${safeName(r.name)}_seed${shot.seed}.png`, filters: [{ name: "PNG 画像", extensions: ["png"] }] });
    if (!path) return;
    await writeFile(path, await loadRunFile(run.id, shot.image));
    setSaved(`保存しました:${path}`);
  };

  const done = run.results.filter((r) => r.status === "done").length;
  const style = cols ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` } : undefined;

  return (
    <section>
      <div className="row results-head">
        <h3 style={{ margin: 0 }}>
          結果 {done}/{run.results.length}
        </h3>
        <span className="muted small-text">
          seed {run.seed}
          {count > 1 && `〜${run.seed + count - 1}`} · {run.width}×{run.height} · NSFW {run.nsfw ? "ON" : "OFF"} · {new Date(run.createdAt).toLocaleString("ja-JP")}
        </span>
        <span className="grow" />
        {count > 1 && (
          <div className="segmented" title="同じ番号の画像は、どのモデルも同じ seed です">
            {Array.from({ length: count }, (_, i) => (
              <button key={i} className={i === nth ? "active" : ""} onClick={() => setPicked(i)}>
                {i + 1}枚目
              </button>
            ))}
          </div>
        )}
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
          const shots = shotsOf(run, r);
          const url = urlOf(shotOf(r));
          const canRetry = props.onRetry && (props.canRetry?.(r.profileId) ?? true);
          return (
            <figure key={r.profileId} className={`result is-${r.status}`}>
              <div className="result-image">
                {url ? (
                  <img src={url} alt={r.name} onClick={() => setZoom(r.profileId)} />
                ) : r.status === "running" ? (
                  <div className="spinner" />
                ) : (
                  <span className="muted small-text">{STATUS_LABEL[r.status]}</span>
                )}
              </div>
              {count > 1 && (
                <div className="shots">
                  {Array.from({ length: count }, (_, i) => {
                    const u = urlOf(shots[i]);
                    return (
                      <button key={i} className={i === nth ? "active" : ""} disabled={!u} onClick={() => setPicked(i)} title={`${i + 1}枚目(seed ${run.seed + i})${shots[i]?.seconds === undefined ? "" : ` · ${secondsText(shots[i].seconds!)}`}`}>
                        {u && <img src={u} alt={`${i + 1}枚目`} />}
                      </button>
                    );
                  })}
                </div>
              )}
              <figcaption>
                <div className="row tight">
                  <strong className="grow ellipsis">{r.name}</strong>
                  {r.status !== "done" && <span className={`badge ${r.status}`}>{STATUS_LABEL[r.status]}</span>}
                </div>
                <TimeText shots={shots} count={count} />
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
                  {url && (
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
      {zoomIndex >= 0 && (
        <ImageZoom
          items={shown.map((r) => ({ url: urlOf(shotOf(r))!, label: r.name, note: r.detail }))}
          index={zoomIndex}
          onIndex={(i) => setZoom(shown[i].profileId)}
          rows={count > 1 ? { label: `${nth + 1}/${count}枚目`, onMove: moveShot } : undefined}
          onClose={() => setZoom(null)}
        />
      )}
    </section>
  );
}
