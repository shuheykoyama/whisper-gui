# bench — Cohere Transcribe 2 のローカル評価（2026-12-09）

whisper-cli（Whisper large-v3-turbo）の置き換え候補として、Cohere Transcribe 2 を
この Mac でローカル実行し、日本語の録音の文字起こしと SRT 出力の方法を決めた記録。

## 結論

```
① crispasr -f <wav> --vad --vad-export-raw <vad.json>           # VAD 区間（数秒）
② bun bench/vadpad.ts <vad.json> > <vadpad.json>                # 開始位置の補正
③ crispasr-vk --gpu-backend vulkan --device 0 \
     -m cohere-transcribe-2-q8_0.gguf -f <wav> -l ja -t 8 \
     --vad-import <vadpad.json> -ojf -of <out>                  # 文字起こし（GPU で約 14〜20 倍速、
                                                                #   失敗時は CPU 版 crispasr で約 6.4 倍速）
④ bun bench/ojf2srt.ts <out>.json > <out>.srt                   # 字幕の区切り
```

- 認識の区切り（VAD 区間）と、表示の区切り（字幕）を分けている。
  区間を細かくすると文脈が切れて精度と速度が落ちるため、認識は長い区間のまま行い、
  字幕は単語タイムスタンプから ④ で区切る。
- 1 時間の録音で GPU なら約 3〜5 分、CPU なら約 10 分の見込み（未測定）。

## 環境

| 項目   | 値                                                                                         |
| ------ | ------------------------------------------------------------------------------------------ |
| Mac    | MacBook Pro 16" 2019、i9-9980HK（AVX2 / FMA / F16C 対応）、32 GB                           |
| 実行系 | CrispASR v0.8.57 `crispasr-macos-x86_64.tar.gz`（CPU。Metal は無効のビルド）               |
| モデル | `cstr/cohere-transcribe-2.0-GGUF` の Q8_0（2.3 GB）、比較用に Nano Q8_0（504 MB）          |
| 配置   | 本体 `~/.local/opt/crispasr/v0.8.57/`、モデル `~/.local/share/models/cohere-transcribe-2/` |
| 素材   | 日本語の会話録音（2 話者）の先頭 5 分、16 kHz・モノラル WAV                                |

## 測定結果（5 分の素材）

| 設定                                 | 処理時間                | 区間 / 字幕                 | 所見                                                        |
| ------------------------------------ | ----------------------- | --------------------------- | ----------------------------------------------------------- |
| 2B・VAD なし                         | 56.6 秒（5.3 倍速）     | 字幕 1 個（5 分）           | 本文は良いが SRT として使えない                             |
| Nano・VAD なし                       | 15.6 秒（約 19 倍速）   | 字幕 1 個                   | 速いが固有名詞・文の誤りが 2B より多い                      |
| 2B `--vad`                           | 40〜41 秒（7.3 倍速）   | 11 区間                     | 本文は最良。ただし字幕が最長約 2 分、冒頭の発話を取りこぼす |
| 2B `-ml 40`                          | 45.7 秒                 | 字幕多数                    | **不採用**：文字が欠け、句読点が消える                      |
| `--vad -vp 200 -vmsd 10`             | 41 秒                   | 7 区間                      | 逆効果：区間がさらにまとまった                              |
| `--vad -ck 10`                       | 41 秒                   | 11 区間                     | 効果なし（下記「分かったこと」1）                           |
| `--vad-export -ck 10` → import       | 84 秒（3.6 倍速）       | 37 区間                     | 字幕は良いが、文脈が切れて精度が落ちた                      |
| `--vad -vm marblenet`                | 25.7 秒                 | 11 区間                     | **不採用**：冒頭は取れるが途中の発話が大量に抜ける          |
| `--vad -vt 0.3`                      | 59.5 秒（5.0 倍速）     | 9 区間                      | 冒頭の 2 文字は取りこぼし、1 か所欠落                       |
| `--vad-export`（30 秒分割）＋補正    | 48.6 秒                 | 17 区間                     | 冒頭は取れたが、分割位置で文が途切れた                      |
| **`--vad-export-raw`＋補正（採用）** | **46.7 秒（6.4 倍速）** | **11 区間 → 字幕 約 70 個** | 冒頭と区間頭の取りこぼしが解消。`--vad` との差は句読点程度  |

タイムスタンプは 2 か所（4.37 秒、217.89 秒）で再生して一致を確認した。

## GPU（Vulkan / Radeon Pro 5600M）

v0.8.57 を自前ビルド（Metal は使わない。AMD GPU での Metal は既知の不具合があるため）:

```
cd (ghq list -p CrispStrobe/CrispASR)   # git checkout v0.8.57 + submodule
bash scripts/configure-macos-intel.sh build-vk avx2 -DGGML_VULKAN=ON \
  -DCMAKE_C_COMPILER_LAUNCHER= -DCMAKE_CXX_COMPILER_LAUNCHER=   # ccache を使わない
cmake --build build-vk --target crispasr-cli -j 16
```

`ggml_vulkan` は 0 = Radeon Pro 5600M、1 = UHD Graphics 630 を検出。`--gpu-backend vulkan --device 0` で実行。

| モデル・設定（同じ VAD 区間を import） | 処理時間                         | CPU 時間（usr） | 本文                |
| -------------------------------------- | -------------------------------- | --------------- | ------------------- |
| 2B CPU `-t 8`                          | 46.7 秒（6.4 倍速）              | 約 326 秒※      | 基準                |
| **2B Vulkan `-t 8`**                   | **15.3〜21.2 秒（14〜20 倍速）** | **7.6 秒**      | **CPU 版と一致**    |
| 2B Vulkan `-t 4`                       | 21.9 秒                          | 9.7 秒          | —                   |
| 2B Vulkan `-t 2`                       | 42.9 秒                          | 19.5 秒         | —                   |
| Nano CPU `-t 8`                        | 14.6 秒（20.6 倍速）             | —               | 基準                |
| Nano Vulkan `-t 8`                     | 19.8 秒（15.2 倍速）             | —               | 句読点 1 か所のみ差 |

※ VAD なし 5 分全体での値。

- 2B は Vulkan で約 2〜3 倍速く、CPU 使用時間は約 1/40。文字起こし中も他の作業を妨げにくい。
- `-t` は減らすと遅くなる（CPU 側に残る処理がある）うえ CPU 時間も減らないので `-t 8` のままでよい。
- 単語タイムスタンプは一部で 80〜240 ms 程度ずれる（GPU の数値誤差）。字幕用途では問題ない。
- Nano は計算量が小さく、GPU への転送の負担が上回るため CPU の方が速い。
- 1 回目の GPU 実行は遅め（21.2 秒）だった。シェーダの準備によるものと推測（未検証）。

**採用: 2B は Vulkan（`--device 0 -t 8`）、失敗時は CPU 版の配布バイナリ。**

## 分かったこと（CrispASR のソースで確認）

1. cohere_v2 は `CAP_INTERNAL_CHUNKING` を宣言しているため、`-ck` を明示しても
   VAD 区間は分割されない（`examples/cli/crispasr_chunk_context_gate.h`）。
2. VAD 区間は「間隔 1 秒未満、または直前の区間が 3 秒未満」なら結合される
   （`src/crispasr_vad.h` の `crispasr_post_merge_vad_slices`）。`-vp` を広げると結合が増える。
3. `-vmsd` はこの経路の VAD オプションに渡されていない。
4. `--vad-export`（raw なし）は 30 秒で分割する。`--vad-export-raw` は分割しない。
   import 側は cohere_v2 では再分割しない。
5. Intel 版は m4a を ffmpeg 経由で読む（`--help` の表示）。入力は事前に 16 kHz モノラル WAV にする。
6. `-ojf` の `words[]` は日本語では 1〜数文字単位で、句読点を含まない。
   句読点は本文と突き合わせて復元する（`ojf2srt.ts`）。`-ojf` を付けても本文は変わらない。

## 未解決・既知の制約

- 人名・社名の表記が区切り方で揺れる。Transcribe 2 にはホットワード・語彙指定がないため、
  後段の置換表で直す想定。
- 日本語タイムスタンプの精度は Cohere も未検証（モデルカード）。今回は 2 点の目視のみ。
- 聞き取りにくい箇所は、区間の取り方だけで書き起こしが揺れる。
- GPU 版は自前ビルドのため、CrispASR 更新のたびに再ビルドが必要。Homebrew の
  vulkan-loader / lame / opus に実行時依存し、Homebrew は Intel Mac を Tier 3（サポート外）とした。
  MoltenVK も非推奨化（2026-11）。GUI では Vulkan 版を優先し、失敗時は CPU 版に切り替える。
- 1 時間の録音全体での処理時間と、実行中の体感負荷（`-t 8` / `-t 6`）は未測定。

## ファイル

- `vadpad.ts` / `vadpad.test.ts` — ② の区間補正（`bun test` で検証）
- `ojf2srt.ts` — ④ の SRT 生成
- `audio/`, `out/` — 素材と出力（`.gitignore` で除外）
