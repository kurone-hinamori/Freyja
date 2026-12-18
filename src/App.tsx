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
import { UpdateBanner } from "./components/UpdateBanner";
import { ErrorBoundary } from "./components/ErrorBoundary";

export type View = { kind: "compare" } | { kind: "history" } | { kind: "models" } | { kind: "model"; id: string } | { kind: "settings" };

export default function App() {
  const [view, setView] = useState<View>({ kind: "compare" });
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [ready, setReady] = useState(false);
  const [version, setVersion] = useState("");
  const compare = useCompare(settings);
  const saving = useRef<number | undefined>(undefined);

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

  const changeSettings = (s: Settings) => {
    setSettings(s);
    // 文字を打つたびに書き込まないよう、少し待ってから保存する
    window.clearTimeout(saving.current);
    saving.current = window.setTimeout(() => void saveSettings(s).catch(() => undefined), 400);
  };

  const nav = (label: string, target: View, active: boolean) => (
    <button className={`nav${active ? " active" : ""}`} onClick={() => setView(target)}>
      {label}
    </button>
  );

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">FREYJA</div>
        {nav("比較", { kind: "compare" }, view.kind === "compare")}
        {nav("履歴", { kind: "history" }, view.kind === "history")}
        {nav("モデル", { kind: "models" }, view.kind === "models" || view.kind === "model")}
        {compare.busy && (
          <div className="side-run">
            <span className="running small-text">生成中</span>
            <span className="muted small-text">{compare.status}</span>
          </div>
        )}
        <div className="spacer" />
        {nav("設定", { kind: "settings" }, view.kind === "settings")}
        {version && <div className="version">v{version}</div>}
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
              {view.kind !== "compare" && (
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
                    <ModelsPage settings={settings} onChange={changeSettings} busy={compare.busy} onOpen={(id) => setView({ kind: "model", id })} />
                  ) : view.kind === "model" ? (
                    <ProfileEditor settings={settings} id={view.id} onChange={changeSettings} onBack={() => setView({ kind: "models" })} />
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
