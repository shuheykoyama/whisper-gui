# whisper-gui 指示書（brief）

> このファイルは `docs/brief.md` として保存して使う。Claude Code は最初にこのファイル全体を読むこと。

## 0. 最初にやること

1. §11 に従って `CLAUDE.md` と `.claude/settings.json` を作成する（`.claude/` が無ければ作る）。
2. jj で最初のチェンジを作る（`jj describe -m "..."` → `jj new`）。
3. **実装には入らない。** §10 の形式で「設計案と実装計画」を提示し、私の承認を待つ。

## 1. ゴールと非ゴール

**ゴール**: ブラウザから音声ファイルをアップロードすると、ローカルの whisper.cpp（Whisper large-v3-turbo）で文字起こしし、タイムスタンプ付き SRT を得られる。完全ローカル、単一ユーザー、1台の Mac で完結する。

**非ゴール（YAGNI。必要になるまで作らない）**: 認証、DB、複数ユーザー、動画入力、90分超の音声の分割、`.txt` / `.vtt` 出力、言語切替 UI、スレッド数 UI、ドラッグ&ドロップ専用 JS、結果のダイアログ表示・コピーボタン、アップロード進捗、ETA 表示、launchd での常駐化、外部公開、GPU 利用。

## 2. 環境（検証済みの事実）

- Mac: 2019 16-inch MacBook Pro（Intel i9-9980HK 8コア/16スレッド、32 GB RAM、macOS 26.x）。シェルは fish。ランタイムは mise 管理の Bun 1.4.5、ffmpeg、jj。
- whisper-cli（CPU ビルド、Metal OFF）: `~/whisper.cpp/build/bin/whisper-cli`
- モデル: `~/whisper.cpp/models/ggml-large-v3-turbo.bin`
- VAD モデル: `~/whisper.cpp/models/ggml-silero-v6.2.0.bin`（`convert-silero-vad-to-ggml.py` や `for-tests-*.bin` を使わないこと）
- 実測: 2分サンプル（`~/Downloads/sample2.wav`）が、本体が冷えている時に約49秒、熱い時に約95秒。熱でスロットリングする（`pmset -g therm` の `CPU_Speed_Limit` が 28〜44% まで下がる）。90分音声の見積もりは約52〜68分（外挿）。2分サンプル実行時のピークメモリは約1.9 GiB。
- **GPU は不採用（検証済み）**: Metal ビルドは Mac 全体が落ちた。Vulkan ビルドは CPU の約4.3倍遅い。Metal / Vulkan のビルドやフラグを試さないこと。
- `~/whisper.cpp` は変更しない。
- 既存の fish 関数 `transcribe_whisper` は別物。触らない。

## 3. 決定済みの事項（変えたい場合は理由つきで提案し、承認を得る）

- **ランタイム**: Bun + TypeScript（strict、`any` 禁止）。npm CLI は使わない（依存追加は `bun add`）。サーバーの実行時依存はゼロにする。開発用依存は `typescript` と `@types/bun` のみ。
- **フロント**: 素の HTML + CSS + **htmx 4.0.x（完全固定）**。ビルドなし。`bun add htmx.org@<完全固定>` で入れ、`node_modules/htmx.org/dist/htmx.min.js` をサーバーが直接配信する（コピーは持たない）。
- **一覧の更新**: `hx-trigger="every 2s"` のポーリング + `hx-swap="outerMorph"`。未完了のジョブがある間だけポーリングし、全て終われば、トリガー属性を外した断片を返して止める。
- **入力**: 音声のみ。上限は90分（5,400秒）。変換後の WAV のバイト数 ÷ 32,000 で秒数を判定し、超過したらそのジョブを失敗にして理由を表示する。
- **出力**: SRT のみ（`-osrt`）。
- **言語**: `ja` 固定。
- **スレッド数**: 環境変数 `WHISPER_THREADS`（既定 8）。8 未満なら `nice -n 19` を付ける。
- **実行**: 直列キュー（同時実行は1つ）。
- **キャンセル**: キュー中のジョブは除去、実行中のジョブは子プロセスを終了する。`whisper-cli` まで確実に落ちること。
- **保存**
  - 出力: `~/Downloads/whisper/<yyyymmdd-hhmmss>-<乱数4桁>_<サニタイズした名前>.srt`（フラットな1ファイル）。
  - 作業領域: 同じボリューム上の `~/.cache/whisper-gui/<id>/`。完了後に出力先へ `rename` で移す。
  - アップロードの複製と WAV は、成功・失敗・キャンセルのいずれでも削除する。私の元ファイルには触れない。
  - 起動時: 出力先の `*.srt` を「完了」として一覧に出し、作業領域の残骸を掃除する。失敗したジョブはメモリ上にのみ残す。
- **サーバー**: `127.0.0.1` のみで listen。ポートは既定 8787（env `PORT`）。`Origin` / `Host` を検査して不一致は 403。`maxRequestBodySize` は 1 GB を明示する。アップロード用のルートはアイドルタイムアウトを延長する（Bun の既定は10秒）。
- **HTML の生成**: `html` タグ付きテンプレートと `esc()`（1か所）のみ。`innerHTML` と文字列結合は禁止。エラー応答も HTML 断片で返す（htmx 4 は 204 / 304 以外の全応答を swap する）。
- **結果の表示**: `GET /jobs/:id/srt` を `text/plain; charset=utf-8` で返し、新規タブで開くリンクと、ダウンロードのリンクを出す。
- **設定**: すべて環境変数で上書きできるようにする（`OUT_DIR`、`WORK_DIR`、`WHISPER_BIN`、`WHISPER_MODEL`、`VAD_MODEL`、`PORT`、`WHISPER_THREADS`、`MAX_SECONDS`）。テストで本物を汚さないため。

## 4. 構成の叩き台（YAGNI で最小に。増やすのは実際に必要になってから）

```
scripts/transcribe.sh   # 1ファイルの変換 + 文字起こし。whisper のフラグの唯一の定義場所
src/server.ts           # ルーティング、配信
src/jobs.ts             # 直列キュー、状態、キャンセル
src/html.ts             # html テンプレートと esc()
public/index.html, public/style.css
test/
```

### `scripts/transcribe.sh` の契約

- 使い方: `transcribe.sh <入力ファイル> <作業ディレクトリ>` → 成功時に `<作業ディレクトリ>/out.srt` を作る。
- bash 3.2 互換（macOS 標準）で書く。`set -euo pipefail`。失敗を握りつぶさない。
- 変換: `ffmpeg -y -i <in> -vn -map 0:a:0 -ar 16000 -ac 1 -c:a pcm_s16le <wav>`
- WAV のバイト数 ÷ 32,000 が `MAX_SECONDS`（既定 5400）を超えたら、`whisper-cli` に進まず exit 3 とメッセージを返す。
- 実行: `caffeinate -i [nice -n 19] whisper-cli -m <model> -f <wav> -l ja -t <N> -mc 0 --vad --vad-model <vad> -osrt -of <作業dir>/out`（進捗用に `-pp` を想定。形式は実機で確認）
- 終了コード: 0 = 成功、3 = 長すぎ、それ以外 = 失敗。stderr に進捗とエラーを出す。

### API

- `GET /` UI
- `POST /jobs`（multipart、フィールド名 `file`、複数可）→ 一覧の断片を返す
- `GET /jobs` 一覧の断片（ポーリング用）
- `POST /jobs/:id/cancel`
- `GET /jobs/:id/srt`
- `GET /htmx.js`

### UI（1画面）

`<input type="file" multiple accept="audio/*">` と、ジョブ一覧（名前・状態・進捗・経過時間・「表示」「ダウンロード」「キャンセル」）。状態は `queued / running / done / failed`。失敗時は stderr の末尾を数行表示する。進捗が取れない場合は `<progress>` を不定状態にし、経過時間のみ出す。

## 5. 設計原則（判断基準）

- KISS / YAGNI: 必要になるまで作らない。迷ったら小さいほうを選ぶ。
- DRY は「知識」の重複に適用する。似たコードの重複は許容し、3回目の重複が出てから抽象化する（誤った抽象化より重複のほうが安い）。
- 単一責任は軽く適用する（サーバー = キューと UI、スクリプト = 変換方法）。
- Gall の法則: 動く最小のものから育てる。
- Boring technology: 依存を増やさない。新規性は htmx 4 の採用だけに使う。
- ルールは規約でなく機械で強制する（型、テスト、`bun run check`）。
- 読み手の負担を優先する。1チェンジ = 1つの論理変更で、diff を小さく保つ。

## 6. 作業方針

- 順序は「設計・実装計画の提示 → 私の承認 → 実装」。
- 実装後は、自分で §8 の動作確認を先に行ってから報告する。画面の見た目は私が目視する。
- 事実は推測で書かず、公式ドキュメントか実機で確認し、根拠つきで報告する。「調べられなかった」で止まらず、代替手段を試す。
- 設計の説明には、代替案・弱点・反論を含める。
- 返答は日本語。結論を先に、簡潔に。冗長な前置きや末尾の締めの一文は不要。

## 7. 禁止事項

- `~/whisper.cpp` の変更、GPU / Metal / Vulkan の使用。
- 1時間級の音声の実行（熱で時間がかかるため、必要なら私に依頼する）。テストの実音声は2分サンプルのみ。
- `whisper-cli` を同時に複数走らせること。
- 既存の `~/Downloads/whisper/` 内のファイルの変更・削除。テストは `OUT_DIR` / `WORK_DIR` を一時ディレクトリに向ける。`WHISPER_BIN` を差し替えた疑似バイナリで、推論なしの高速テストも作る。
- `git` コマンド（§9）。

## 8. 受け入れ基準

1. 2分サンプルが、アップロード → 完了 → SRT の表示・ダウンロードまで通る（実際の `whisper-cli`）。
2. m4a / mp3 / ogg / flac / wav が変換できる（2分サンプルから `ffmpeg` で生成してテストする）。
3. 同名ファイルを同時に2回アップロードしても衝突しない。
4. ファイル名に `<script>` を含めても、実行されず文字として表示される（`bun test` と実ブラウザ）。
5. ページを再読み込みしても、一覧が復元される（完了分は出力先の SRT から）。
6. サーバー停止・キャンセルの後に、`whisper-cli` / `ffmpeg` / `caffeinate` の子プロセスが残らない（`pgrep` で確認）。
7. 90分を超える音声は、`whisper-cli` を走らせず「超過」で失敗する（5,400秒超の無音ファイルを `ffmpeg` で生成してテスト）。
8. SRT の最終時刻が、音声の長さを超えない（2分サンプルで自動確認。長尺のずれは私が実機で聴き比べる）。
9. `bun run check` が通る。`check` は、`tsc --noEmit`（strict）、禁止パターンの検査（`: any` / `as any` / `innerHTML` が `src/` に無いこと）、`bun test` を含む。
10. `127.0.0.1` のみで listen し、`Origin` 不一致の POST が 403 になる。

## 9. VCS は jj のみ

- 現在のリポジトリは jj の colocated（`.jj` と `.git` が共存）。Claude Code は git リポジトリとして認識するが、**git コマンドは使わない**。
- 使うコマンド: 状態 `jj st`、差分 `jj diff`、履歴 `jj log`、説明 `jj describe -m "..."`、次へ `jj new`。
- remote は無い。push しない。`.gitignore` は jj も尊重する（`node_modules/` などを書く）。
- コミットメッセージの書き方は、最初の計画の「確認したい点」に含めて私に聞く。

## 10. 最初の応答に含める内容（実装はまだしない）

1. **実機・ドキュメントで確認した事実**（下記を調べた結果。根拠つき）
   - `whisper-cli -pp` の stderr の形式（進捗%）。取れない場合の代替。
   - Bun の `maxRequestBodySize` の既定値と、`formData()` のメモリ挙動（1 GB 上限の動作）。
   - 固定する htmx 4.0.x の具体的なバージョン（レジストリで確認。公式のインストールページは beta2 のままで古い）。
   - ポーリング停止の方式（トリガー属性を外す方式と HTTP 286 のどちらが動くか。公式ドキュメントの記述が割れている）。
   - アップロード用ルートのアイドルタイムアウトの延長方法。
   - 子プロセス（caffeinate / nice 経由の `whisper-cli`）を確実に終了させる方法。
2. **設計案**: ファイル構成、API、状態遷移、エラー処理。
3. **代替案・弱点・反論**: 主要な決定ごとに、少なくとも1つ。
4. **実装ステップ**: 1ステップ = 1チェンジ。各ステップの検証方法つき。
5. **私に確認したい点**: コミットメッセージの慣習など。

## 11. ブートストラップ

### `CLAUDE.md`（このまま作成する）

```markdown
# whisper-gui

ローカル完結の文字起こし GUI（Bun + TypeScript + htmx 4 + whisper.cpp）。仕様は docs/brief.md。

## VCS は jj のみ（最重要）
- jj の colocated リポジトリ（.jj と .git）。git リポジトリと表示されるが、git コマンドは使わない（.claude/settings.json で拒否）。
- 状態 `jj st` / 差分 `jj diff` / 履歴 `jj log` / 説明 `jj describe -m` / 次へ `jj new`
- 1チェンジ = 1論理変更。push しない。

## 技術
- Bun + TypeScript strict、`any` 禁止。サーバー実行時依存ゼロ。npm CLI は使わない（`bun add`）。
- HTML は `html` タグ付きテンプレートと `esc()` のみ。`innerHTML`・文字列結合は禁止。
- Whisper のフラグは scripts/transcribe.sh だけに書く。

## 禁止
- ~/whisper.cpp の変更、GPU / Metal / Vulkan の使用、1時間級の音声の実行。
- 既存の ~/Downloads/whisper/ 内のファイルの変更・削除。
- テストの実音声は2分サンプルのみ。whisper-cli を同時に複数走らせない。

## 検証
- `bun run check`（tsc strict + 禁止パターン + bun test）。
- 不確実なことは推測せず調べ、根拠つきで報告する。
```

### `.claude/settings.json`（出発点。構文は公式ドキュメントで確認して調整する）

```json
{
  "permissions": {
    "deny": ["Bash(git *)"]
  }
}
```

作成後、`/permissions` で反映を確認し、`git status` が拒否されることを実際に試す。反映されない場合は私に再起動を依頼する。拒否ルールが効かない既知の報告もあるため、`CLAUDE.md` の記述と両方で守る。

## 12. 参考 URL（実装前に再確認する）

- htmx 4: https://four.htmx.org/patterns/polling ／ https://four.htmx.org/patterns/progress-bar/ ／ https://four.htmx.org/patterns/file-upload ／ https://four.htmx.org/docs/morphing-swaps-guide ／ https://four.htmx.org/docs/get-started/installation
- Bun の HTTP サーバー: https://bun.com/docs/runtime/http/server
- jj と Git の互換性: https://docs.jj-vcs.dev/latest/git-compatibility/
- Claude Code の権限: https://code.claude.com/docs/en/permissions
