# 使い方: fish bench/compare.fish cpu|gpu idle|yt
set be $argv[1]
set cond $argv[2]
set B ~/.local/share/models/cohere-transcribe-2/cohere-transcribe-2-q8_0.gguf
set out "bench/out/full_"$be"_"$cond
set common -m $B -f bench/audio/full.wav -l ja -t 8 --vad-import bench/out/full.vadpad.json -ojf -of $out

function report --on-signal INT --on-process-exit %self
    echo "$be $cond end "(date +%H:%M:%S)" elapsed: "(math (date +%s) - $t0)" s"
end

date +"start %H:%M:%S"
set t0 (date +%s)
if test $be = cpu
    crispasr $common 2>&1 >/dev/null | grep transcribed
else
    crispasr-vk --gpu-backend vulkan --device 0 $common 2>&1 >/dev/null | grep transcribed
end
