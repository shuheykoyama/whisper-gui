#!/bin/bash
# Stand-in for whisper-cli. Behaviour is set through environment variables:
#   FAKE_LOG      file that receives "<pid> <niceness> <arguments>" per run
#   FAKE_SLEEP    seconds to keep running
#   FAKE_EXIT     exit status
#   FAKE_SRT      content of the SRT ("none" writes no file, "empty" writes 0 bytes)
#   FAKE_LOCK     directory used to detect two runs at once
#   FAKE_IGNORE_TERM  set to ignore SIGTERM
set -euo pipefail

out=
args=("$@")
while [ $# -gt 0 ]; do
  if [ "$1" = -of ]; then out=$2; fi
  shift
done

if [ -n "${FAKE_IGNORE_TERM:-}" ]; then trap '' TERM; fi
if [ -n "${FAKE_LOG:-}" ]; then echo "$$ $(ps -o nice= -p $$ | tr -d ' ') ${args[*]}" >>"$FAKE_LOG"; fi
if [ -n "${FAKE_LOCK:-}" ]; then
  mkdir "$FAKE_LOCK" 2>/dev/null || { echo "error: concurrent run" >&2; exit 99; }
fi

echo "whisper_print_progress_callback: progress =  42%" >&2
if [ -n "${FAKE_SLEEP:-}" ]; then sleep "$FAKE_SLEEP"; fi
echo "fake whisper last words" >&2

if [ -n "${FAKE_LOCK:-}" ]; then rmdir "$FAKE_LOCK"; fi
if [ "${FAKE_EXIT:-0}" != 0 ]; then exit "$FAKE_EXIT"; fi
case "${FAKE_SRT:-}" in
  none) ;;
  empty) : >"$out.srt" ;;
  *) printf '1\n00:00:00,000 --> 00:00:01,000\n%s\n\n' "${FAKE_SRT:-hello}" >"$out.srt" ;;
esac
