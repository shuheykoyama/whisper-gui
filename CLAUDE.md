# whisper-gui

ローカル完結の文字起こし GUI（Bun + TypeScript + htmx 4 + whisper.cpp）。仕様は docs/brief.md。

## VCS は jj のみ（最重要）
- jj の colocated リポジトリ（.jj と .git）。git リポジトリと表示されるが、git コマンドは使わない（.claude/settings.json で拒否）。
- 状態 `jj st` / 差分 `jj diff` / 履歴 `jj log` / 説明 `jj describe -m` / 次へ `jj new`
- 1チェンジ = 1論理変更。push しない。

## 技術
- Bun + TypeScript strict、`any` 禁止。サーバーの実行時依存はゼロ（配信資産の htmx のみ）。npm CLI は使わない（`bun add`）。
- HTML は `html` タグ付きテンプレートと `esc()` のみ。`innerHTML`・文字列結合は禁止。
- エンジンのフラグは scripts/transcribe.sh だけに書く。

## 禁止
- ~/whisper.cpp、CrispASR のチェックアウト・ビルド・モデルの変更。
- Metal の使用（GPU は crispasr-vk の Vulkan のみ）。1時間級の音声の実行。
- 既存の ~/Downloads/whisper/ 内のファイルの変更・削除。
- テストの実音声は2分サンプルのみ。実エンジン（crispasr / crispasr-vk）を同時に複数走らせない。

## 検証
- 起動は `bun run start`（既定は http://127.0.0.1:8787/）。
- `bun run check`（tsc strict + 禁止パターン + bun test）。
- 不確実なことは推測せず調べ、根拠つきで報告する。
