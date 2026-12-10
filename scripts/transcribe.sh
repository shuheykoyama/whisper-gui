#!/bin/bash
# Usage: transcribe.sh <input file> <work dir>
# Writes <work dir>/out.srt. Progress and errors go to stderr, together with the lines
# "stage: <convert|vad|asr|srt>" and "engine: <gpu|cpu-fallback>" that the server reads.
# Exit status: 0 success, 3 audio longer than MAX_SECONDS, anything else failure.
# Must stay compatible with bash 3.2 (the macOS /bin/bash).
set -euo pipefail

fail() {
  echo "error: $*" >&2
  exit 1
}

[ $# -eq 2 ] || fail "usage: transcribe.sh <input file> <work dir>"
input=$1
work=$2
here=$(cd "$(dirname "$0")" && pwd)

cpu=${CRISPASR_BIN:-$HOME/.local/bin/crispasr}
vk=${CRISPASR_VK_BIN:-$HOME/.local/bin/crispasr-vk}
model=${CRISPASR_MODEL:-$HOME/.local/share/models/cohere-transcribe-2/cohere-transcribe-2-q8_0.gguf}
vad=${VAD_MODEL:-$HOME/.cache/crispasr/ggml-silero-v6.3.0.bin}
threads=${CRISPASR_THREADS:-8}
max=${MAX_SECONDS:-5400}

# a leading zero would make the arithmetic below read the number as octal
[[ $threads =~ ^[1-9][0-9]*$ ]] || fail "CRISPASR_THREADS must be a positive integer: $threads"
[[ $max =~ ^[1-9][0-9]*$ ]] || fail "MAX_SECONDS must be a positive integer: $max"
[ -f "$input" ] || fail "input file not found: $input"
[ -d "$work" ] || fail "work directory not found: $work"
# crispasr prints its whole usage after these errors, which would bury the cause
[ -x "$cpu" ] || fail "crispasr not found or not executable: $cpu"
[ -x "$vk" ] || fail "crispasr-vk not found or not executable: $vk"
[ -f "$model" ] || fail "model not found: $model"
# Without -vm, crispasr downloads this model into ~/.cache/crispasr on first use of --vad.
# It is pinned here so that a run never touches the network.
[ -f "$vad" ] || fail "VAD model not found: $vad (run \"crispasr -f <wav> --vad --vad-export-raw /tmp/vad.json\" once to download it)"

if [ "${KILL_ON_STDIN_EOF:-0}" = 1 ]; then
  # The caller holds the write end of our stdin and runs us as a process group
  # leader. EOF therefore means the caller is gone, even if it was SIGKILLed.
  # A background job of a non-interactive shell gets /dev/null as stdin, so the
  # pipe has to be handed over on another descriptor.
  exec 3<&0
  (
    while read -r _ <&3; do :; done
    kill -TERM 0 # the whole process group: this script and its children
  ) &
  watchdog=$!
  trap 'kill "$watchdog" 2>/dev/null || true' EXIT
  # the commands below must not share the pipe
  exec 3<&- </dev/null
fi

echo "stage: convert" >&2
wav=$work/audio.wav
# -t stops converting just past the limit, so a huge input cannot fill the disk
ffmpeg -nostdin -hide_banner -loglevel error -y -i "$input" \
  -vn -map 0:a:0 -ar 16000 -ac 1 -c:a pcm_s16le -t $((max + 2)) "$wav" ||
  fail "ffmpeg could not convert the input"

# 16 kHz mono 16-bit PCM is 32000 bytes per second; the WAV header is lost in the
# integer division
bytes=$(wc -c <"$wav")
if ((bytes / 32000 > max)); then
  echo "error: audio is longer than the limit of $max seconds" >&2
  exit 3
fi

# Recognition runs on long VAD slices (short ones lose context); subtitles are cut
# from the word timestamps afterwards. --require-vad turns a VAD model that fails
# to load into an error, where crispasr would carry on and report "no speech".
echo "stage: vad" >&2
"$cpu" -f "$wav" --vad -vm "$vad" --require-vad --vad-export-raw "$work/vad.json" >/dev/null ||
  fail "crispasr could not detect speech (VAD), exit status $?"

# nothing to transcribe: a 0-byte SRT means "no speech"
if grep -Eq '"num_slices": *0([^0-9]|$)' "$work/vad.json"; then
  : >"$work/out.srt"
  exit 0
fi

# VAD can miss a quiet onset, so widen the start of every slice
bun "$here/vadpad.ts" "$work/vad.json" >"$work/vadpad.json" || fail "vadpad.ts failed"

echo "stage: asr" >&2
asr_args=(-m "$model" -f "$wav" -l ja -t "$threads" --vad-import "$work/vadpad.json" -ojf -of "$work/out" -pp)
gpu_log=$work/gpu.err
status=0
# stdout (the transcript) is dropped; stderr is kept for the GPU check and passed on
caffeinate -i "$vk" --gpu-backend vulkan --device 0 ${asr_args[@]+"${asr_args[@]}"} 2>&1 >/dev/null |
  tee "$gpu_log" >&2 || status=$?

# With Vulkan unavailable crispasr-vk warns and finishes on the CPU with status 0, so the
# marker line tells whether the GPU was really used. A failing run is repeated once on the CPU.
if [ "$status" -ne 0 ]; then
  echo "crispasr-vk failed with status $status, running again on the CPU" >&2
  rm -f "$work/out.json"
  caffeinate -i "$cpu" ${asr_args[@]+"${asr_args[@]}"} >/dev/null || fail "crispasr exited with status $?"
  echo "engine: cpu-fallback" >&2
elif grep -q 'using preferred GPU backend: Vulkan' "$gpu_log"; then
  echo "engine: gpu" >&2
else
  echo "engine: cpu-fallback" >&2
fi
[ -f "$work/out.json" ] || fail "crispasr did not write its JSON output"

echo "stage: srt" >&2
bun "$here/ojf2srt.ts" "$work/out.json" >"$work/out.srt" || fail "ojf2srt.ts failed"
