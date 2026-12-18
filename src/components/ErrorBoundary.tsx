import { Component, type ReactNode } from "react";

/** 画面の表示中に起きたエラーを、真っ白にせずに知らせる */
export class ErrorBoundary extends Component<{ children: ReactNode; onBack: () => void }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="page">
        <h2>画面を表示できませんでした</h2>
        <p className="error">{error.message}</p>
        <p className="muted">設定と履歴は消えていません。比較の画面に戻ってやり直してください。</p>
        <button
          className="primary"
          onClick={() => {
            this.setState({ error: null });
            this.props.onBack();
          }}
        >
          比較の画面に戻る
        </button>
      </div>
    );
  }
}
