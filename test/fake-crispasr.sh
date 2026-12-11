#!/bin/bash
# Stand-in for crispasr and crispasr-vk: the tests symlink it under both names.
# Behaviour is set through environment variables:
#   FAKE_LOG      file that receives "<vad|asr> <name> <pid> <arguments>" per run
#   FAKE_SLICES   number of VAD slices (default 2); FAKE_NO_SPEECH=1 makes it 0
#   FAKE_SLEEP    seconds the transcription takes
#   FAKE_EXIT     exit status of the transcription
#   FAKE_SRT      the transcript ("none" writes no JSON, "empty" has no segments)
#   FAKE_ERROR    the last stderr line of a transcription (default "fake crispasr last words")
#   FAKE_PARTIAL  end the stderr of a transcription with a line that has no newline
#   FAKE_LOCK     directory used to detect two transcriptions at once
#   FAKE_IGNORE_TERM  set to ignore SIGTERM
#   FAKE_GPU      crispasr-vk only: "fail" crashes, "silent-cpu" warns and goes on without the GPU
set -euo pipefail

name=$(basename "$0")
args=("$@")
vad_out=
out=
while [ $# -gt 0 ]; do
  case "$1" in
    --vad-export-raw) vad_out=$2 ;;
    -of) out=$2 ;;
  esac
  shift
done

log() {
  if [ -n "${FAKE_LOG:-}" ]; then echo "$1 $name $$ ${args[*]}" >>"$FAKE_LOG"; fi
}

if [ -n "$vad_out" ]; then
  log vad
  count=${FAKE_SLICES:-2}
  if [ -n "${FAKE_NO_SPEECH:-}" ]; then count=0; fi
  slices=
  for ((k = 0; k < count; k++)); do
    start=$((k * 32000 + 16000))
    end=$((start + 16000))
    slices="$slices${slices:+, }{ \"start\": $start, \"end\": $end, \"t0_cs\": $((start / 160)), \"t1_cs\": $((end / 160)) }"
  done
  printf '{\n  "crispasr_vad": {\n    "version": 1,\n    "kind": "vad_segments",\n    "sample_rate": 16000,\n    "num_slices": %s,\n    "slices": [%s]\n  }\n}\n' \
    "$count" "$slices" >"$vad_out"
  echo "crispasr: exported $count VAD speech segment(s) to '$vad_out'" >&2
  exit 0
fi

log asr
if [ "$name" = crispasr-vk ]; then
  case "${FAKE_GPU:-}" in
    fail)
      echo "ggml_vulkan: device lost (fake)" >&2
      exit 134
      ;;
    silent-cpu)
      echo "crispasr_init_gpu_backend: WARNING: --gpu-backend 'vulkan' requested but no matching GPU device found, falling back to auto" >&2
      ;;
    *) echo "crispasr_init_gpu_backend: using preferred GPU backend: Vulkan0" >&2 ;;
  esac
fi

if [ -n "${FAKE_IGNORE_TERM:-}" ]; then trap '' TERM; fi
if [ -n "${FAKE_LOCK:-}" ]; then
  mkdir "$FAKE_LOCK" 2>/dev/null || { echo "error: concurrent run" >&2; exit 99; }
fi

echo "crispasr: progress =  42% (1/2 slices)" >&2
if [ -n "${FAKE_SLEEP:-}" ]; then sleep "$FAKE_SLEEP"; fi
echo "${FAKE_ERROR:-fake crispasr last words}" >&2
if [ -n "${FAKE_PARTIAL:-}" ]; then printf 'partial line' >&2; fi

if [ -n "${FAKE_LOCK:-}" ]; then rmdir "$FAKE_LOCK"; fi
if [ "${FAKE_EXIT:-0}" != 0 ]; then exit "$FAKE_EXIT"; fi
case "${FAKE_SRT:-}" in
  none) ;;
  empty) echo '{"transcription":[]}' >"$out.json" ;;
  *)
    text=${FAKE_SRT:-hello}
    printf '{"transcription":[{"text":"%s","offsets":{"from":0,"to":1000},"words":[{"text":"%s","offsets":{"from":0,"to":1000}}]}]}\n' \
      "$text" "$text" >"$out.json"
    ;;
esac
