import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import type { Settings } from "./types";
import { DEFAULT_SETTINGS } from "./types";
import { loadSettings, saveSettings } from "./lib/storage";
import { useCompare } from "./lib/useCompare";
import { ComparePage } from "./components/ComparePage";
import { HistoryPage } from "./components/HistoryPage";
import { ModelsPage } from "./components/ModelsPage";
import { ProfileEditor } from "./components/ProfileEditor";
import { SettingsView } from "./components/SettingsView";
import { clampSide, SideResizer } from "./components/SideResizer";
import { UpdateBanner } from "./components/UpdateBanner";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { hasLab, LABS } from "./components/labs";

export type View = { kind: "compare" } | { kind: "history" } | { kind: "models" } | { kind: "model"; id: string } | { kind: "lab"; id: string } | { kind: "settings" };

export default function App() {
  const [view, setView] = useState<View>({ kind: "compare" });
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [ready, setReady] = useState(false);
  const [version, setVersion] = useState("");
  const compare = useCompare(settings);
  const saving = useRef<number | undefined>(undefined);
  /** 開いたことのある専用ページ(画面を移っても入力や結果が消えないよう、隠すだけにする) */
  const [labs, setLabs] = useState<string[]>([]);

  const open = (target: View) => {
    if (target.kind === "lab" && !labs.includes(target.id)) setLabs((l) => [...l, target.id]);
    setView(target);
  };
  /** 左のメニューの幅。ドラッグしている間だけ dragWidth を使い、離したら設定に保存する */
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const sideWidth = dragWidth ?? clampSide(settings.sideWidth);
  const labList = useRef<HTMLDivElement>(null);
  const labProfiles = settings.profiles.filter(hasLab);

  useEffect(() => {
    void loadSettings().then((s) => {
      setSettings(s);
      setReady(true);
      // 初めて起動したときに登録したモデルも残す
      void saveSettings(s).catch(() => undefined);
    });
    getVersion()
      .then(setVersion)
      .catch(() => undefined);
  }, []);

  // モデルの一覧などから専用ページを開いたとき、左の一覧でも選択中の項目が見えるようにする
  useEffect(() => {
    if (view.kind === "lab") labList.current?.querySelector(".nav.active")?.scrollIntoView({ block: "nearest" });
  }, [view]);

  const changeSettings = (s: Settings) => {
    setSettings(s);
    // 文字を打つたびに書き込まないよう、少し待ってから保存する
    window.clearTimeout(saving.current);
    saving.current = window.setTimeout(() => void saveSettings(s).catch(() => undefined), 400);
  };

  const nav = (label: string, target: View, active: boolean) => (
    <button className={`nav${active ? " active" : ""}`} title={label} onClick={() => open(target)}>
      {label}
    </button>
  );

  return (
    <div className="app" style={{ gridTemplateColumns: `min(${sideWidth}px, 45vw) minmax(0, 1fr)` }}>
      <aside className="side">
        <div className="side-body">
          <div className="brand">FREYJA</div>
          {nav("比較", { kind: "compare" }, view.kind === "compare")}
          {nav("履歴", { kind: "history" }, view.kind === "history")}
          {nav("モデル", { kind: "models" }, view.kind === "models" || view.kind === "model")}
          {labProfiles.length > 0 && <div className="nav-label">専用ページ</div>}
          {labProfiles.length > 0 && (
            <div className="nav-list" ref={labList}>
              {labProfiles.map((p) => (
                <div key={p.id} className="nav-sub">
                  {nav(p.name, { kind: "lab", id: p.id }, view.kind === "lab" && view.id === p.id)}
                </div>
              ))}
            </div>
          )}
          {compare.busy && (
            <div className="side-run">
              <span className="running small-text">生成中</span>
              <span className="muted small-text side-status" title={compare.status}>
                {compare.status}
              </span>
            </div>
          )}
          <div className="spacer" />
          {nav("設定", { kind: "settings" }, view.kind === "settings")}
          {version && <div className="version">v{version}</div>}
        </div>
        <SideResizer
          width={sideWidth}
          onChange={setDragWidth}
          onCommit={(w) => {
            setDragWidth(null);
            changeSettings({ ...settings, sideWidth: w });
          }}
        />
      </aside>
      <main className="main">
        <UpdateBanner />
        <div className="content">
          {ready && (
            <>
              {/* 生成中に画面を移っても入力や結果が消えないよう、比較の画面は隠すだけにする */}
              <div hidden={view.kind !== "compare"}>
                <ErrorBoundary onBack={() => setView({ kind: "compare" })}>
                  <ComparePage settings={settings} onChange={changeSettings} compare={compare} onOpenProfile={(id) => setView({ kind: "model", id })} />
                </ErrorBoundary>
              </div>
              {labs.map((id) => {
                const p = settings.profiles.find((x) => x.id === id);
                const Lab = p && LABS[p.engine]?.page;
                if (!p || !Lab) return null;
                return (
                  <div key={`${id}:${p.engine}`} hidden={!(view.kind === "lab" && view.id === id)}>
                    <ErrorBoundary onBack={() => setView({ kind: "compare" })}>
                      <Lab settings={settings} profile={p} onOpenSettings={() => setView({ kind: "model", id })} />
                    </ErrorBoundary>
                  </div>
                );
              })}
              {view.kind !== "compare" && view.kind !== "lab" && (
                <ErrorBoundary key={view.kind === "model" ? `model:${view.id}` : view.kind} onBack={() => setView({ kind: "compare" })}>
                  {view.kind === "history" ? (
                    <HistoryPage
                      busy={compare.busy}
                      onOpenInCompare={(run, urls) => {
                        compare.show(run, urls);
                        setView({ kind: "compare" });
                      }}
                    />
                  ) : view.kind === "models" ? (
                    <ModelsPage settings={settings} onChange={changeSettings} busy={compare.busy} onOpen={(id) => setView({ kind: "model", id })} onOpenLab={(id) => open({ kind: "lab", id })} />
                  ) : view.kind === "model" ? (
                    <ProfileEditor settings={settings} id={view.id} onChange={changeSettings} onBack={() => setView({ kind: "models" })} onOpenLab={(id) => open({ kind: "lab", id })} />
                  ) : (
                    <SettingsView settings={settings} onChange={changeSettings} />
                  )}
                </ErrorBoundary>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
