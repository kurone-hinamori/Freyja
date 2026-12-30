import { useEffect, useState } from "react";
import type { EngineKind, Settings } from "../types";
import { activeLoras, comfyFileLists, ENGINES, engineOf, type FileLists, PROMPT_STYLE_LABEL } from "../lib/comfy";
import { usagesOf } from "../lib/licenses";
import { newId, newProfile } from "../lib/storage";
import { useDragSort } from "../lib/useDragSort";
import { LABS } from "./labs";
import { LicenseIcons, LicenseLegend } from "./LicenseIcons";

/** 登録したモデルの一覧。順番を変えたり、増やしたり、消したりする */
export function ModelsPage(props: { settings: Settings; onChange: (s: Settings) => void; onOpen: (id: string) => void; onOpenLab: (id: string) => void; busy: boolean }) {
  const { settings, onChange } = props;
  const profiles = settings.profiles;
  const [engine, setEngine] = useState<EngineKind>("checkpoint");

  // 「自動」のファイルが何になるかは、ComfyUI の一覧で決まる
  const [lists, setLists] = useState<FileLists | null>(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let live = true;
    setLists(null);
    setOffline(false);
    comfyFileLists({ comfyUrl: settings.comfyUrl }).then(
      (l) => live && setLists(l),
      () => live && setOffline(true),
    );
    return () => {
      live = false;
    };
  }, [settings.comfyUrl]);

  const setProfiles = (list: typeof profiles) => onChange({ ...settings, profiles: list });

  const move = (from: number, to: number) => {
    if (props.busy || to < 0 || to >= profiles.length) return;
    const list = [...profiles];
    list.splice(to, 0, ...list.splice(from, 1));
    setProfiles(list);
  };
  const sort = useDragSort(move);

  const add = () => {
    const p = newProfile(engine);
    setProfiles([...profiles, p]);
    props.onOpen(p.id);
  };

  const duplicate = (i: number) => {
    const src = profiles[i];
    const copy = { ...structuredClone(src), id: newId(), name: `${src.name}のコピー` };
    setProfiles([...profiles.slice(0, i + 1), copy, ...profiles.slice(i + 1)]);
  };

  const remove = (i: number) => {
    if (!window.confirm(`「${profiles[i].name}」の登録を消しますか?(ComfyUI のファイルや、これまでの比較の画像は消えません)`)) return;
    setProfiles(profiles.filter((_, k) => k !== i));
  };

  return (
    <div className="page narrow">
      <header className="page-head">
        <h2>モデル</h2>
      </header>
      <p className="muted">
        比較に使う画像生成のモデルを登録します。モデルごとにファイル・ステップ数・プロンプトの書き方などを設定できます。同じモデルを設定違いで複数登録して比べることもできます。
      </p>

      {/* モデルが増えてもスクロールせずに登録できるよう、一覧より上に置く */}
      <section className="card">
        <h3>モデルを登録する</h3>
        <label className="field">
          <span>種類</span>
          <select value={engine} onChange={(e) => setEngine(e.target.value as EngineKind)}>
            {Object.values(ENGINES).map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
          <small className="muted">{engineOf(engine).note}</small>
        </label>
        <div className="row" style={{ marginBottom: 0 }}>
          <button className="primary" onClick={add}>
            登録して設定を開く
          </button>
        </div>
      </section>

      <section className="card">
        {profiles.length === 0 && <p className="muted">まだ登録されていません。</p>}
        <ul className="model-list">
          {profiles.map((p, i) => {
            const def = engineOf(p.engine);
            return (
              <li key={p.id} {...sort.row(i)}>
                {profiles.length > 1 && (
                  <span className={`grip${props.busy ? " disabled" : ""}`} title={props.busy ? "生成中は順番を変えられません" : "ドラッグで順番を変える(Esc で取りやめ)"} {...(props.busy ? {} : sort.handle(i))}>
                    ⠿
                  </span>
                )}
                <div className="order">
                  <button className="small ghost" disabled={i === 0 || props.busy} onClick={() => move(i, i - 1)} title="上へ">
                    ▲
                  </button>
                  <button className="small ghost" disabled={i === profiles.length - 1 || props.busy} onClick={() => move(i, i + 1)} title="下へ">
                    ▼
                  </button>
                </div>
                <button className="model-name" onClick={() => props.onOpen(p.id)}>
                  <strong>{p.name}</strong>
                  <span className="muted small-text">
                    {def.label} · {PROMPT_STYLE_LABEL[p.promptStyle]}
                    {activeLoras(p.loras).length > 0 && ` · LoRA ${activeLoras(p.loras).length}つ`}
                    {p.note && ` · ${p.note}`}
                  </span>
                </button>
                <LicenseIcons grant={usagesOf(p, lists)} />
                {LABS[p.engine] && (
                  <button className="small" onClick={() => props.onOpenLab(p.id)} title={LABS[p.engine]!.features}>
                    専用ページ
                  </button>
                )}
                <button className="small" onClick={() => props.onOpen(p.id)}>
                  設定
                </button>
                <button className="small" onClick={() => duplicate(i)}>
                  複製
                </button>
                <button className="small" disabled={props.busy} onClick={() => remove(i)}>
                  削除
                </button>
              </li>
            );
          })}
        </ul>
        {profiles.length > 0 && <LicenseLegend />}
        {offline && <p className="muted small-text">ComfyUI に接続できないため、ファイルが「自動」のモデルのアイコンは出していません。</p>}
      </section>
    </div>
  );
}
