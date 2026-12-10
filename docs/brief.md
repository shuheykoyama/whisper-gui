# whisper-gui 指示書（brief）— 第2版：CrispASR への置き換えと普段使いの仕上げ

> このファイルは `docs/brief.md` として保存して使う。Claude Code は最初にこのファイル全体と `bench/README.md` を読むこと。
> 第1版（whisper-cli で動く最小版）は実装・テスト済み。この版は、その変更点と今回の作業を定める。

## 0. 現状と今回の目的

- **v1 は実装済み**: Bun + htmx 4 の UI、直列キュー、キャンセル、起動時の復元、テスト一式（`test/`）、`bun run check`。文字起こしは `scripts/transcribe.sh` が `whisper-cli`（Whisper large-v3-turbo、CPU）を呼ぶ。
- **今回の目的**: エンジンを **CrispASR + Cohere Transcribe 2（2B Q8_0）** に置き換え、既定で GPU（Vulkan）を使い、失敗時は CPU 版に切り替える。そのうえで、実際の録音で普段使いできる状態にする。
- 置き換えの根拠と手順の全体は `bench/README.md`（評価記録）。**この版の §2〜§3 の事実は、そこから転記したもの。** 食い違いがあれば `bench/README.md` を正とし、私に知らせる。

### 最初にやること

1. `CLAUDE.md`、この brief、`bench/README.md` を読む。`jj st` と `jj log` で現状を確認する。
2. **実装には入らない。** §10 の形式で「設計案と実装計画」を提示し、私の承認を待つ。

## 1. ゴールと非ゴール

**ゴール**: ブラウザから音声ファイルをアップロードすると、ローカルの CrispASR（Cohere Transcribe 2）で文字起こしし、タイムスタンプ付き SRT を得られる。完全ローカル、単一ユーザー、1台の Mac で完結する。日常的に、`bun run start` で起動して使える。

**非ゴール（YAGNI。必要になるまで作らない）**: 認証、DB、複数ユーザー、動画入力、90分超の音声の分割、`.txt` / `.vtt` 出力、言語切替 UI、スレッド数 UI、ドラッグ&ドロップ専用 JS、結果のダイアログ表示・コピーボタン、アップロード進捗、**ETA 表示**（GPU の処理時間が 5〜12.5 分とばらつくため、当てにならない）、launchd での常駐化、外部公開、人名・社名の置換表（別の変更として後で）。

## 2. 環境（検証済みの事実。出典は `bench/README.md`）

- Mac: 2019 16-inch MacBook Pro（Intel i9-9980HK 8コア/16スレッド、Radeon Pro 5600M 8 GB、32 GB RAM、macOS 26.x）。シェルは fish。ランタイムは mise 管理の Bun 1.4.5、ffmpeg、jj。
- CrispASR v0.8.57。CPU 版は配布バイナリ（`~/.local/opt/crispasr/v0.8.57/`、コマンド名 `crispasr`）、GPU 版は自前ビルドの Vulkan 版（コマンド名 `crispasr-vk`）。**どちらが PATH 上のどこにあり、どう起動しているか（シンボリックリンク、fish の関数など）は未確認。§10 で実機で確認すること。**
- モデル: `~/.local/share/models/cohere-transcribe-2/cohere-transcribe-2-q8_0.gguf`（2.3 GB）。
- 実行コマンド（評価で確定した流れ）:
  1. `crispasr -f <wav> --vad --vad-export-raw <vad.json>`（VAD 区間。CPU 版）
  2. `bun bench/vadpad.ts <vad.json> > <vadpad.json>`（区間の開始位置の補正）
  3. `crispasr-vk --gpu-backend vulkan --device 0 -m <q8_0.gguf> -f <wav> -l ja -t 8 --vad-import <vadpad.json> -ojf -of <out>`（失敗時は `crispasr` で同じ引数から Vulkan 関連を除いて実行）
  4. `bun bench/ojf2srt.ts <out>.json > <out>.srt`（単語タイムスタンプから字幕に区切る）
- 入力は事前に 16 kHz・モノラルの WAV にする。VAD の区間分割は、認識用（長い区間のまま）と字幕用（④で区切る）を分けている。**この分離は崩さない**（区間を細かくすると精度と速度が落ちる）。
- 実測（53 分 46 秒の録音）: GPU 298〜749 秒（3回）、CPU 720 秒（1回）。5分の素材では GPU が約 14〜20 倍速、CPU が約 6.4 倍速。**処理時間は同じ条件でも約 2.5 倍ばらつく。**
- 熱: 全力の負荷で CPU は約 1 分で約 100℃に達し、`CPU_Speed_Limit` が下がる。GPU 実行中も同様に下がる。設定では緩和できないと検証済み（低電力モード、Turbo Boost 無効化系は性能が落ちるため不採用）。**文字起こしの実行中は、他の重い作業が遅くなる前提とする**（GPU 版実行中の他作業への影響は未測定）。
- Mac の設定: 自動グラフィックス切り替えはオフ（Radeon を常に優先）。`--device 0` が Radeon Pro 5600M、`1` が UHD Graphics 630。
- **Metal は使わない。** whisper.cpp の Metal ビルドで Mac 全体が落ちた実績がある。Vulkan（MoltenVK 経由）は、CrispASR v0.8.57 の自前ビルドで、53 分の録音を含む複数回の実行で問題が出ていない。ただし、`crispasr-vk` が Metal を使う経路を持つ可能性は否定できないため、GPU 実行中の挙動（ハング、残留プロセス）は §8 で必ず確認する。
- GPU 版は自前ビルドのため、CrispASR の更新のたびに再ビルドが必要。Homebrew の `vulkan-loader` / `lame` / `opus` に実行時依存し、MoltenVK は 2026-11 に非推奨化された。**CrispASR のチェックアウト、ビルド、モデルは変更しない。**
- 既存の fish 関数 `transcribe_whisper` は別物。触らない。`~/whisper.cpp` は変更しない（v2 では使わなくなる）。

## 3. 決定済みの事項（変えたい場合は理由つきで提案し、承認を得る）

v1 から**変えない**もの（実装済み）: Bun + TypeScript（strict、`any` 禁止、サーバーの実行時依存ゼロ）、htmx 4.0.2 固定とポーリング方式、音声のみ・90分（5,400秒）上限、`ja` 固定、直列キュー、キャンセル（プロセスグループごと終了）、保存場所と名前、起動時の復元、`127.0.0.1` のみで listen と `Origin` / `Host` 検査、HTML の生成（`html` タグと `esc()`）、結果の表示（`GET /jobs/:id/srt`）、設定は環境変数で上書き可能。

**変える・足すもの**:

- **エンジン**: `scripts/transcribe.sh` の中身を、上記 ①〜④ の流れに置き換える。変換と長さの検査（`MAX_SECONDS`、終了コード 3）は今のまま。
- **GPU が既定、使えないときは CPU へ**: 実測（§10 の確認）で、Vulkan が使えない場合（デバイスなし、ICD なし）の `crispasr-vk` は、警告を出して CPU で走り終え、**終了コード 0** になる。そのため判定は 2 段にする。
  - `crispasr-vk` が 0 以外で終了した場合は、同じジョブを `crispasr` で一度だけ再実行する。
  - 終了コード 0 でも、GPU 成功のマーカー行（`crispasr_init_gpu_backend: using preferred GPU backend: Vulkan0`）が stderr になければ、CPU で完了しているので、その結果を採用して `cpu-fallback` とする（再実行しない）。
  - ユーザーのキャンセル、長すぎ（終了コード 3）、入力の不備では再実行しない。どちらを使ったか（`gpu` / `cpu-fallback`）をジョブに記録し、完了表示に出す。
- **処理時間の記録**: ジョブの実処理時間をサーバーのログに1行で出す（段階ごと：変換 / VAD / 認識 / 字幕）。段階名と実行系は、スクリプトが stderr に `stage: <名前>` と `engine: <gpu|cpu-fallback>` の行で伝える。
- **進捗**: 認識の段階の stderr に `crispasr: progress =  33% (1/3 slices)` が出る（スライス数ごと。スライスが 1 個なら出ない）。これを `<progress>` に使う。ほかの段階と、進捗が出るまでは不定状態にし、段階名を表示する。
- **`vadpad.ts` / `ojf2srt.ts` の置き場所**: 実行時に必要になるので、`bench/` から `scripts/` へ移す（テストは `test/` へ）。`bench/` は評価用に残す。スクリプトは PATH の `bun` を使う（サーバーの環境変数をそのまま引き継ぐ）。
- **環境変数**: `WHISPER_BIN` / `WHISPER_MODEL` / `VAD_MODEL` / `WHISPER_THREADS` は、`CRISPASR_BIN`（CPU、既定 `~/.local/bin/crispasr`）、`CRISPASR_VK_BIN`（GPU、既定 `~/.local/bin/crispasr-vk`）、`CRISPASR_MODEL`、`VAD_MODEL`（既定 `~/.cache/crispasr/ggml-silero-v6.3.0.bin`、欠けていれば復旧方法つきで失敗）、`CRISPASR_THREADS`（既定 8）に置き換える。`nice` は廃止（`-t` を減らしても遅くなるだけで CPU 時間は減らないため）。
- **テスト用の偽バイナリ**: `test/fake-whisper.sh` に相当する、偽の `crispasr` / `crispasr-vk` を用意し、推論なしの高速テストを維持する。GPU 失敗 → CPU 再実行も、偽バイナリで検証する。

## 4. 構成（現状。増やすのは必要になってから）

```
scripts/transcribe.sh   # 1ファイルの変換 + 文字起こし。エンジンのフラグの唯一の定義場所
scripts/vadpad.ts       # （bench/ から移動）
scripts/ojf2srt.ts      # （bench/ から移動）
src/server.ts           # ルーティング、配信
src/jobs.ts             # 直列キュー、状態、キャンセル、stderr の読み取り
src/html.ts             # html テンプレートと esc()
public/index.html, public/style.css
test/                   # bun test。E2E は E2E=1 の時だけ（bun run test:e2e）
bench/                  # 評価記録（README.md）と計測用スクリプト
```

### `scripts/transcribe.sh` の契約（変更後）

- 使い方: `transcribe.sh <入力ファイル> <作業ディレクトリ>` → 成功時に `<作業ディレクトリ>/out.srt` を作る。
- bash 3.2 互換（macOS 標準）。`set -euo pipefail`。失敗を握りつぶさない。
- 変換、長さの検査（超過は終了コード 3 と「limit of N seconds」を含むメッセージ）は現行のまま。
- 実行は `caffeinate -i` の配下で行う。子プロセス（`crispasr`、`crispasr-vk`、`bun`、`ffmpeg`）がすべて、キャンセルとサーバー停止（SIGKILL を含む）で消えること。現行の仕組み（プロセスグループ、`KILL_ON_STDIN_EOF`）を維持する。
- 終了コード: 0 = 成功、3 = 長すぎ、それ以外 = 失敗。stderr に進捗と、失敗時の原因（末尾 5 行が UI に出る）。
- 出力が空（音声なし）でも、`out.srt`（0 バイト）を作って成功とする。現行の「音声なし」表示と整合させる。

### API・UI

v1 と同じ。UI に足すのは、段階の表示、使用した実行系（GPU / CPU）、処理時間のみ。画面は 1 枚のまま。

## 5. 設計原則（判断基準）

- KISS / YAGNI: 必要になるまで作らない。迷ったら小さいほうを選ぶ。
- DRY は「知識」の重複に適用する。似たコードの重複は許容し、3回目の重複が出てから抽象化する。
- 単一責任は軽く適用する（サーバー = キューと UI、スクリプト = 変換方法）。
- Gall の法則: 動く最小のものから育てる。
- Boring technology: 依存を増やさない。
- ルールは規約でなく機械で強制する（型、テスト、`bun run check`）。
- 読み手の負担を優先する。1チェンジ = 1つの論理変更で、diff を小さく保つ。

## 6. 作業方針

- 順序は「設計・実装計画の提示 → 私の承認 → 実装」。
- 実装後は、自分で §8 の動作確認を先に行ってから報告する。画面の見た目は私が目視する。
- 事実は推測で書かず、公式ドキュメント、ソース（CrispASR のソースは ghq 配下にある）、実機で確認し、根拠つきで報告する。「調べられなかった」で止まらず、代替手段を試す。
- 設計の説明には、代替案・弱点・反論を含める。
- 返答は日本語。結論を先に、簡潔に。冗長な前置きや末尾の締めの一文は不要。

## 7. 禁止事項

- `~/whisper.cpp`、CrispASR のチェックアウト・ビルド・モデルの変更。
- **Metal の使用**（`--gpu-backend metal` など）。GPU は `crispasr-vk` の Vulkan のみ。
- 1時間級の音声の実行（熱で時間がかかり、他の作業を妨げるため。必要なら私に依頼する）。テストの実音声は 2 分サンプル（`~/Downloads/sample2.wav`）のみ。
- 実エンジン（`crispasr` / `crispasr-vk`）を同時に複数走らせること。E2E の前に、残留プロセスがないことを確認する。
- 既存の `~/Downloads/whisper/` 内のファイルの変更・削除。テストは `OUT_DIR` / `WORK_DIR` を一時ディレクトリに向ける。偽バイナリで、推論なしの高速テストも維持する。
- `git` コマンド（§9）。

## 8. 受け入れ基準

v1 の基準（1〜10）を、エンジンの置き換えに合わせて維持する。変更・追加のみ記す。

1. 2分サンプルが、アップロード → 完了 → SRT の表示・ダウンロードまで通る（実際の `crispasr` / `crispasr-vk`）。GPU 経路と、CPU フォールバックの両方で確認する（CPU 側は、GPU 版を失敗させる設定で強制する）。
2. m4a / mp3 / ogg / flac / wav が変換できる。
3. 同名ファイルの同時アップロード、XSS、再読み込みでの復元、127.0.0.1 のみ・Origin 検査は、v1 のとおり。
4. **サーバー停止・キャンセルの後に、`crispasr` / `crispasr-vk` / `ffmpeg` / `caffeinate` / `bun`（スクリプトが起動したもの）の子プロセスが残らない**（`pgrep` で確認）。GPU 実行中のキャンセル後に、次のジョブが正常に動くこと（GPU が使えない状態に陥らない）。
5. 90分を超える音声は、エンジンを走らせず「超過」で失敗する。
6. SRT の最終時刻が、音声の長さを超えない。字幕が 1 個で数分に及ぶような、長すぎる字幕が出ない（上限は `ojf2srt.ts` の仕様に従い、2分サンプルで確認）。
7. GPU 版が終了コード 0 以外で失敗したとき、同じジョブが CPU 版で完了する。Vulkan が使えず `crispasr-vk` が終了コード 0 のまま CPU で走り終えたとき（GPU 成功のマーカー行がない）は、その結果を採用する。どちらも完了表示に「CPU（フォールバック）」と出る。キャンセルや長すぎでは再実行しない。
8. 処理時間（段階別）がサーバーのログに出る。
9. `bun run check` が通る。
10. 偽バイナリのテストは、実エンジンなしで完結する。

私が実機で行うこと（Claude Code は依頼しない）: 実際の録音（30〜60分）での完走、SRT の聴き比べ、GPU 実行中の他作業への影響の体感。

## 9. VCS は jj のみ

- 現在のリポジトリは jj の colocated（`.jj` と `.git` が共存）。**git コマンドは使わない**。
- 使うコマンド: 状態 `jj st`、差分 `jj diff`、履歴 `jj log`、説明 `jj describe -m "..."`、次へ `jj new`。
- remote は無い。push しない。`.gitignore` は jj も尊重する。
- コミットメッセージの書き方は、これまでの履歴（`jj log`）に合わせる。

## 10. 最初の応答に含める内容（実装はまだしない）

1. **実機・ソースで確認した事実**（根拠つき）
   - `crispasr` と `crispasr-vk` の実体パス、起動方法（PATH、シンボリックリンク、fish の関数や環境変数）、実行時依存（Homebrew の dylib、Vulkan の ICD の指定など）。bash から（サーバーが spawn する形で）起動できること。
   - CrispASR の stderr の形式（進捗として使える行があるか。なければ、段階表示のみにする案）。2分サンプルで、各段階の stderr を採取して示す。
   - `--vad` の VAD モデルの指定・既定値（①で必要なモデルの有無）。
   - Vulkan が使えないとき（デバイスなし、ドライバ不具合）の `crispasr-vk` の終了コードと挙動。フォールバックの判定条件に使う。
   - GPU 実行中にキャンセルしたときの後始末（プロセス、GPU の状態）。
   - `ojf2srt.ts` が、単語が 0 個のときに空の SRT を出すか。
   - モデルの読み込み時間、メモリと VRAM の使用量（2分サンプルで、実行ごとの読み込みが許容できるか）。
2. **設計案**: ファイル構成、環境変数、状態遷移、エラー処理、フォールバック、進捗の扱い。
3. **代替案・弱点・反論**: 主要な決定ごとに、少なくとも 1 つ（例: 常駐ワーカーとしてモデルを保持する案、フォールバックの条件、スクリプトと TS のどちらにパイプラインを置くか）。
4. **既存テストへの影響の一覧**（`transcribe.test.ts` の固定フラグ、`fake-whisper.sh`、`jobs.test.ts` の進捗・stderr の期待など）。
5. **実装ステップ**: 1 ステップ = 1 チェンジ。各ステップの検証方法つき。
6. **私に確認したい点**。

## 11. `CLAUDE.md` の更新（実装の最初のチェンジで行う）

現行の「禁止」を、次のとおりに置き換える。ほかは変えない。

```markdown
## 禁止

- ~/whisper.cpp、CrispASR のチェックアウト・ビルド・モデルの変更。
- Metal の使用（GPU は crispasr-vk の Vulkan のみ）。1時間級の音声の実行。
- 既存の ~/Downloads/whisper/ 内のファイルの変更・削除。
- テストの実音声は2分サンプルのみ。実エンジン（crispasr / crispasr-vk）を同時に複数走らせない。
```

また「技術」の `Whisper のフラグは scripts/transcribe.sh だけに書く。` は、`エンジンのフラグは scripts/transcribe.sh だけに書く。` に直す。

## 12. 参考

- 評価記録: `bench/README.md`（コマンド、測定結果、熱の調査、未解決事項）
- CrispASR: https://github.com/CrispStrobe/CrispASR（v0.8.57）
- htmx 4: https://four.htmx.org/patterns/polling ／ https://four.htmx.org/patterns/progress-bar/ ／ https://four.htmx.org/patterns/file-upload
- Bun の HTTP サーバー: https://bun.com/docs/runtime/http/server
- jj と Git の互換性: https://docs.jj-vcs.dev/latest/git-compatibility/
