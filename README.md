# Freyja

ComfyUI の画像生成モデルを、同じ文章・同じ seed・同じ大きさで並べて比べるデスクトップアプリです(Windows)。

## 必要なもの

- [ComfyUI](https://github.com/comfyanonymous/ComfyUI)(`http://127.0.0.1:8188` で起動)と、比べたい画像生成のモデル
- [Ollama](https://ollama.com/)(`http://127.0.0.1:11434` で起動)と、日本語を扱えるモデル(日本語の文章からプロンプトを作ります)

ほかのアドレスの ComfyUI・Ollama に接続するときは、`src-tauri/capabilities/default.json` の `http:default` の `allow` にそのアドレスを足してビルドし直してください。

## 使い方

1. **設定**:ComfyUI と Ollama の接続を確かめ、プロンプトを作る Ollama のモデルを選びます。
2. **モデル**:比べたい画像生成のモデルを登録します。モデルごとに設定の画面があり、次を決められます。
   - 種類:MOSS-Image / MiniMax-H3-Image / Anima-Gem-2.9B / チェックポイント(SD1.5・SDXL など)/ カスタム(ComfyUI で書き出したワークフロー)
   - ComfyUI のファイル(MOSS-Image・MiniMax-H3-Image・Anima-Gem-2.9B は自動で選びます)
   - LoRA(いくつでも重ねられ、強さも決められます)。Anima-Gem-2.9B は「Turbo の設定にする」で Turbo LoRA とステップ数などをまとめて入れられます
   - ステップ数・CFG・サンプラー・スケジューラー
   - プロンプトの書き方(英語の文章 / 英語のタグ / 英語のタグ+短い文章 / 日本語のまま)、前後に足す語句、否定のプロンプト
   - 同じモデルを設定違いで複数登録して比べることもできます。上から順に生成します(▲▼で順番を変えます)。
3. **比較**:日本語で絵の説明を書き、使うモデルにチェックを入れて「生成」を押します。
   - Ollama が文章からプロンプトを作り、チェックしたモデルで順番に、同じ seed で1枚ずつ作ります。
   - 終わった分から一覧に並びます。画像を押すと大きく表示し、← → キーでモデルを切り替えられます。
   - **NSFW の ON/OFF**:OFF のときは否定のプロンプトに `nsfw, nude, explicit` を足し、プロンプトも一般向けに和らげます。ON のときは足さず、文章の表現を和らげずにプロンプトにします(モデルごとの NSFW への対応を比べるため)。否定のプロンプトが効かないモデル(MiniMax-H3-Image)では、プロンプトの内容だけが変わります。
   - 「プロンプトだけ作る」で先にプロンプトを作って直してから生成することもできます。
   - 失敗したモデルや、設定を変えたモデルは「作り直す」で、同じ seed・同じプロンプトでそのモデルだけ作り直せます。
4. **専用ページ**:比較の画面にはない、モデルの種類ごとの機能を試すページです。左の「専用ページ」か、モデルの一覧の「専用ページ」から開きます。ファイルやステップ数などは、そのモデルの設定を使います。
   - **MOSS-Image**(ComfyUI の公式テンプレートと同じ設定)。描く → 結果を直す、を1ページで試せます。
     - 描きたい絵を日本語で書き、エンハンサーと枠(BBOX)をチェックで足していきます。両方を同時に使えます(エンハンサーで詳しくするのは全体の説明だけで、枠はそのまま渡します)。
     - 「比べる」で、エンハンサーなし・枠なし・書いた文のまま、のどれかを同じ seed で並べて描けます。一度に描く枚数(バッチサイズ、1〜10)も選べます。
     - エンハンサー:MOSS-Image のテキストエンコーダー(Qwen3.5)が短い指示を詳しい英語のキャプションに書き直します。システムプロンプトは、ComfyUI に入っている公式テンプレート(`image_moss_image_t2i`)から読みます。
     - 枠(BBOX):人物・物・文字の枠を置き、その位置に描かせます(Notos の表紙と同じ操作と作り方)。日本語の説明は Ollama で英語に訳します。
     - 画像を直す:結果の「この画像を編集」か「画像を読み込んで編集」から、Edit LoRA(`moss_image_edit_lora_rank_64_bf16.safetensors`)で指示した所だけを描き直します。直した画像から続けて直せます。
     - Color/Depth Control は、専用の LoRA と MoGe のモデルが必要なため、まだ対応していません。
   - **Anima-Gem-2.9B**
     - Turbo LoRA(`Anima-Gem-2.9B-Turbo-LoRA.safetensors`):4〜8ステップで描き、通常の描き方と同じ seed で並べます。所要時間も出ます。
     - 画家タグ:`@画家名` をプロンプトに足し、画家ごとの画風を同じ seed で並べます。Turbo LoRA と同時にも使えます。
5. **履歴**:比較の結果(画像・プロンプト・設定の説明)は自動で保存されます。「比較の画面で開く」で、続きから作り直せます。

### カスタムのワークフロー

ComfyUI でワークフローを組み、プロンプトの欄に `{{prompt}}`、否定のプロンプトの欄に `{{negative}}`、幅・高さに `{{width}}` `{{height}}`、seed に `{{seed}}` と入れてから、メニューの「Export (API)」で書き出した JSON をモデルの設定に貼り付けます。`{{seed}}` がなければ、KSampler などの seed を比較の seed にそろえます。Save Image は Preview Image に置き換えて、ComfyUI の output フォルダーを増やさないようにします。

## 開発

```
npm install
npm run tauri dev
```

確かめるとき:

```
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

## 保存先

設定は `%APPDATA%\io.github.kurone-hinamori.freyja\settings.json`、比較の履歴は同じフォルダーの `runs\<id>\` にあります(`run.json` と、モデルごとの PNG)。履歴から消したものは `runs\.trash` に移します。

## リリース

- GitHub の Actions で **Bump version** を実行すると、バージョンを上げてタグを付け、インストーラーと自動アップデート用の `latest.json` を Releases に公開します。インストール済みのアプリは、起動時に更新を案内します。
- `v*` のタグを手で push しても同じようにリリースされます。
- 更新の署名鍵は `~/.tauri/freyja.key`(パスワードは `~/.tauri/freyja.key.password`)にあります。公開鍵は `src-tauri/tauri.conf.json` の `plugins.updater.pubkey` に入っています。
  - 秘密鍵とパスワードは、リポジトリの Secrets の `TAURI_SIGNING_PRIVATE_KEY` と `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` に登録します。
  - 鍵をなくすと、インストール済みのアプリに更新を届けられなくなります。バックアップしてください。
