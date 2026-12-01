#!/bin/bash
# Usage: transcribe.sh <input file> <work dir>
# Writes <work dir>/out.srt. Progress and errors go to stderr.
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

bin=${WHISPER_BIN:-$HOME/whisper.cpp/build/bin/whisper-cli}
model=${WHISPER_MODEL:-$HOME/whisper.cpp/models/ggml-large-v3-turbo.bin}
vad=${VAD_MODEL:-$HOME/whisper.cpp/models/ggml-silero-v6.2.0.bin}
threads=${WHISPER_THREADS:-8}
max=${MAX_SECONDS:-5400}

# a leading zero would make the arithmetic below read the number as octal
[[ $threads =~ ^[1-9][0-9]*$ ]] || fail "WHISPER_THREADS must be a positive integer: $threads"
[[ $max =~ ^[1-9][0-9]*$ ]] || fail "MAX_SECONDS must be a positive integer: $max"
[ -f "$input" ] || fail "input file not found: $input"
[ -d "$work" ] || fail "work directory not found: $work"
# whisper-cli prints its whole usage after these errors, which would bury the cause
[ -x "$bin" ] || fail "whisper-cli not found or not executable: $bin"
[ -f "$model" ] || fail "model not found: $model"
[ -f "$vad" ] || fail "VAD model not found: $vad"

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

nice_cmd=()
if ((threads < 8)); then
  nice_cmd=(nice -n 19)
fi

# whisper-cli exits with 3 for some of its own errors, so every failure becomes 1.
# The ${array[@]+...} form keeps bash 3.2 from rejecting an empty array under -u.
caffeinate -i ${nice_cmd[@]+"${nice_cmd[@]}"} "$bin" -ng -m "$model" -f "$wav" \
  -l ja -t "$threads" -mc 0 --vad --vad-model "$vad" -osrt -of "$work/out" -pp >/dev/null ||
  fail "whisper-cli exited with status $?"

[ -f "$work/out.srt" ] || fail "whisper-cli did not write an SRT file"
