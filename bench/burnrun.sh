#!/usr/bin/env bash
# 使い方: bash bench/burnrun.sh <ラベル>
# 10秒テスト → 冷却待ち → 6ラウンド(各50秒)の計測+温度ログ、を1コマンドで行う。
# 環境変数: COOL=冷却待ちの秒数(既定180) SECS=1ラウンドの秒数(既定50)
set -u
label="${1:?ラベルを指定してください (例: lpm_off_3)}"
COOL="${COOL:-180}"
SECS="${SECS:-50}"
dir="$HOME/thermal-logs"
mkdir -p "$dir"
smc="$dir/$label.smc.log"
pre="$dir/$label.pre.txt"
if [ -e "$smc" ]; then
  echo "このラベルは使用済みです: $label (別のラベルにしてください)"
  exit 1
fi

sudo -v || exit 1

# 開始時点の状態を記録
{
  date "+%F %T"
  echo "--- lowpower"
  pmset -g | grep -i lowpower
  echo "--- therm"
  pmset -g therm
  echo "--- batt"
  pmset -g batt | head -2
  echo "--- top CPU processes"
  ps -Ao pcpu,comm -r | head -6
} >"$pre"

echo "[1/3] 10秒テスト"
bun bench/cpuburn.ts 1 10

echo "[2/3] 冷却待ち ${COOL}秒 (何も操作しないでください)"
sleep "$COOL"

echo "[3/3] 6ラウンド計測 (約$((6 * SECS / 60))分)"
n=$(((6 * SECS + 16) / 5))
sudo powermetrics --samplers smc -i 5000 -n "$n" >"$smc" &
pm=$!
sleep 6
bun bench/cpuburn.ts 6 "$SECS"
wait "$pm"

echo "=== 要約 ($label) ==="
awk -v l="$label" '
  /CPU die temperature/ { if (!s) s = $4; c += $4; nc++; if ($4 > cm) cm = $4 }
  /GPU die temperature/ { g += $4; ng++; if ($4 > gm) gm = $4 }
  /^Fan:/ { f += $2; nf++ }
  END {
    printf "%s | CPU start %.1f avg %.1f max %.1f | GPU avg %.1f max %.1f | fan avg %.0f rpm\n",
      l, s, c / nc, cm, g / ng, gm, f / nf
  }' "$smc"
echo "=== 開始時の状態 ($pre) ==="
cat "$pre"
