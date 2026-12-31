# Freyja

ComfyUI の画像生成モデルを、同じ文章・同じ seed・同じ大きさで並べて比べるデスクトップアプリです(Windows)。

## 必要なもの

- [ComfyUI](https://github.com/comfyanonymous/ComfyUI)(`http://127.0.0.1:8188` で起動)と、比べたい画像生成のモデル
- [Ollama](https://ollama.com/)(`http://127.0.0.1:11434` で起動)と、日本語を扱えるモデル(日本語の文章からプロンプトを作ります)

ほかのアドレスの ComfyUI・Ollama に接続するときは、`src-tauri/capabilities/default.json` の `http:default` の `allow` にそのアドレスを足してビルドし直してください。

## 使い方

1. **設定**:ComfyUI と Ollama の接続を確かめ、プロンプトを作る Ollama のモデルを選びます。
2. **モデル**:比べたい画像生成のモデルを登録します。モデルごとに設定の画面があり、次を決められます。
   - 種類:MOSS-Image / MOSS Anime Turbo AIO / MiniMax-H3-Image / Anima(2B / 2.9B)/ Anima-Gem-3.8B / Anima Delta Mix 3.8B Qwen 3.5 / ASTX K2-AniLume / Krea 2 Turbo / Krea 2 RAW / チェックポイント(SD1.5・SDXL など)/ カスタム(ComfyUI で書き出したワークフロー)
   - ComfyUI のファイル(MOSS-Image・MOSS Anime Turbo AIO・MiniMax-H3-Image・Anima-Gem-2.9B・Anima-Gem-3.8B・Anima Delta Mix 3.8B・ASTX K2-AniLume・Krea 2 Turbo・Krea 2 RAW は自動で選びます)。Anima-Gem-3.8B は、ComfyUI に追加ノード [comfyui-anima-3-8B](https://github.com/aivv73/comfyui-anima-3-8B) も必要です。Anima Delta Mix 3.8B は、それに加えて [ComfyUI-Anima-Delta-Q35-V3](https://huggingface.co/Ajax21422/Anima-Delta-Mix-3.8B-Qwen3.5) と [comfyui-qwen35-anima](https://github.com/GumGum10/comfyui-qwen35-anima) が必要です
   - Anima(2B / 2.9B)は、自動では Anima-Gem-2.9B を使います。Anima Base などの派生形は、拡散モデルを選び、そのモデルの推奨のステップ数などを入れます
   - Krea 2 Turbo は、自動では INT8 版(`krea2_turbo_int8_convrot.safetensors`)を使います。NVFP4 版(`krea2_turbo_nvfp4.safetensors`、RTX 50 シリーズ向け)は、拡散モデルで選びます(GPU のメモリは少なく済みますが、RTX 5080 で試した範囲では INT8 版のほうが速く描けました)。並べて比べるときは、一覧で複製して片方のファイルを替えます。Krea 2 RAW は推奨のステップ数・CFG・大きさが Turbo と違うため、別の種類です
   - LoRA(いくつでも重ねられ、強さも決められます)。Anima-Gem-2.9B は「Turbo の設定にする」で Turbo LoRA とステップ数などをまとめて入れられます
   - ステップ数・CFG・サンプラー・スケジューラー
   - プロンプトの書き方(英語の文章 / 英語のタグ / 英語のタグ+短い文章 / 日本語のまま)、前後に足す語句、否定のプロンプト
   - 一覧のアイコンは、生成した画像を Kindle の出版(本)・Pixiv の投稿(絵)に使えることを表します。使うファイルと LoRA のすべてについて配布元のライセンスで確かめたものだけに付き、根拠は `src/lib/licenses.ts` にあります。アイコンがないものは、不可か、はっきりしないものです。法的な助言ではありません
   - 同じモデルを設定違いで複数登録して比べることもできます。上から順に生成します(左端のつまみのドラッグか、▲▼で順番を変えます)。
3. **比較**:日本語で絵の説明を書き、使うモデルにチェックを入れて「生成」を押します。
   - Ollama が文章からプロンプトを作り、チェックしたモデルで順番に、同じ seed で作ります。
   - 1つのモデルで続けて作る枚数(1〜10、既定は3)を選べます。1枚目の時間にはモデルの読み込みが入るため、速さは「2枚目以降」の平均で比べます。時間は ComfyUI の記録から取り、順番待ちは含みません。2枚目からは seed を1ずつ増やし、結果は同じ番号(同じ seed)どうしで並びます。
   - 終わった分から一覧に並びます。画像を押すと大きく表示し、← → キーでモデルを、↑ ↓ キーで何枚目かを切り替えられます。
   - **NSFW の ON/OFF**:OFF のときは否定のプロンプトに `nsfw, nude, explicit` を足し、プロンプトも一般向けに和らげます。ON のときは足さず、文章の表現を和らげずにプロンプトにします(モデルごとの NSFW への対応を比べるため)。否定のプロンプトが効かないモデル(MiniMax-H3-Image・ASTX K2-AniLume・Krea 2 Turbo)では、プロンプトの内容だけが変わります。MOSS Anime Turbo AIO も否定のプロンプトが効かないので、OFF のときはプロンプトに `safe` を足します。
   - 「プロンプトだけ作る」で先にプロンプトを作って直してから生成することもできます。
   - ComfyUI のサーバーがメンテナンス中(503 で `{"status":"maintenance","retry_after":秒数}` を返す)のときは、そのことを表示し、言われた時間が過ぎたら自動で続けます。
   - 失敗したモデルや、設定を変えたモデルは「作り直す」で、同じ seed・同じプロンプトでそのモデルだけ作り直せます。
4. **専用ページ**:比較の画面にはない、モデルの種類ごとの機能を試すページです。左の「専用ページ」か、モデルの一覧の「専用ページ」から開きます。ファイルやステップ数などは、そのモデルの設定を使います。
   - **MOSS-Image**(ComfyUI の公式テンプレートと同じ設定)。描く → 結果を直す、を1ページで試せます。
     - 描きたい絵を日本語で書き、エンハンサーと枠(BBOX)をチェックで足していきます。両方を同時に使えます(エンハンサーで詳しくするのは全体の説明だけで、枠はそのまま渡します)。
     - 「比べる」で、エンハンサーなし・枠なし・書いた文のまま、のどれかを同じ seed で並べて描けます。一度に描く枚数(バッチサイズ、1〜10)も選べます。
     - エンハンサー:MOSS-Image のテキストエンコーダー(Qwen3.5)が短い指示を詳しい英語のキャプションに書き直します。システムプロンプトは、ComfyUI に入っている公式テンプレート(`image_moss_image_t2i`)から読みます。
     - 枠(BBOX):人物・物・文字の枠を置き、その位置に描かせます(Notos の表紙と同じ操作と作り方)。日本語の説明は Ollama で英語に訳します。
     - 画像を直す:結果の「この画像を編集」か「画像を読み込んで編集」から、Edit LoRA(`moss_image_edit_lora_rank_64_bf16.safetensors`)で指示した所だけを描き直します。直した画像から続けて直せます。
     - Color/Depth Control は、専用の LoRA と MoGe のモデルが必要なため、まだ対応していません。
   - **Anima(2B / 2.9B)**
     - Turbo LoRA(`Anima-Gem-2.9B-Turbo-LoRA.safetensors`。2.9B のファイルを選んでいるときだけ):4〜8ステップで描き、通常の描き方と同じ seed で並べます。所要時間も出ます。
     - 画家タグ:`@画家名` をプロンプトに足し、画家ごとの画風を同じ seed で並べます。Turbo LoRA と同時にも使えます。
   - **Anima-Gem-3.8B・Anima Delta Mix 3.8B**
     - 画家タグ:Anima(2B / 2.9B)と同じです。Turbo LoRA は 2.9B 用なので使えません。
   - **ASTX K2-AniLume・Krea 2 Turbo**
     - エンハンサー:テキストエンコーダー(Qwen3-VL)が、書いた文を詳しい英語に書き直してから描きます。指示は、ComfyUI に入っている Krea 2 の公式テンプレート(`image_krea2_turbo_t2i_int8`)から読みます。エンハンサーを使うとき、NSFW が OFF なら一般向けにする指示を足します。
     - 参照画像(試験的):画像を文と一緒にテキストエンコーダーに見せ、色や雰囲気を寄せます。写っている物や場所も混ざり、文が短いと、文に書いた場所より優先されることがあります。専用の LoRA(`krea2_style_reference.safetensors`)を使う公式の画風参照には、まだ対応していません。
     - 「比べる」で、エンハンサーなし・参照画像なし・書いた文のまま、のどれかを同じ seed で並べて描けます。
   - **チェックポイント**(NoobAI-XL・WAI-illustrious など、SDXL のアニメ系向け)
     - 高解像度の仕上げ:描いた画像を広げて弱く描き直し、仕上げの前後を並べます(既定は1.5倍・強さ0.4・20ステップ)。
     - 絵師・キャラクターのタグ:1行に1組ずつ書いたタグを入れ替えて、同じ seed で並べます。
     - 品質タグ:先頭に足す品質タグのあり・なしを並べます。
   - 左に出る名前が途中で切れるときは、メニューの右端の境目をドラッグすると幅を変えられます。ダブルクリックすると、名前がすべて見える幅になります。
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
