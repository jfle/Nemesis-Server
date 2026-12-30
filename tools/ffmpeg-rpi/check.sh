#!/bin/sh
# Checks the packaged ffmpeg in a clean copy of the add-on base image. No Pi hardware here, so this covers
# start-up, the software path and what happens when the decoder is missing.
set -eu
tar -C /opt -xzf "$1/ffmpeg-rpi-aarch64.tar.gz"
F=/opt/ffmpeg-rpi/ffmpeg
$F -hide_banner -version | head -1
$F -hide_banner -hwaccels
$F -hide_banner -hwaccels | grep -qx drm
for x in libx264 aac srt; do $F -hide_banner -encoders 2>/dev/null | grep -q " $x " || { echo "missing encoder $x"; exit 1; }; done
for x in fps scale unsand hwdownload; do $F -hide_banner -filters 2>/dev/null | grep -q " $x " || { echo "missing filter $x"; exit 1; }; done
for x in h264 hevc av1 vp9 aac ac3 eac3 dca truehd opus flac subrip ass; do $F -hide_banner -decoders 2>/dev/null | grep -qE " $x " || echo "NO DECODER $x"; done
cd /tmp; apk add --no-cache ffmpeg >/dev/null
ffmpeg -nostdin -v error -y -f lavfi -i testsrc2=s=1920x1080:r=24:d=13 -f lavfi -i sine=d=13 -c:v libx265 -preset ultrafast \
  -x265-params log-level=none -pix_fmt yuv420p10le -c:a eac3 t.mkv
mkdir o
$F -nostdin -v info -y -hwaccel drm -i t.mkv -map 0:v:0 -map 0:a:0 -vf 'fps=24,scale=min(1280\,iw):-2:flags=fast_bilinear,format=yuv420p' \
  -c:v libx264 -preset ultrafast -crf 23 -g 144 -keyint_min 144 -sc_threshold 0 -c:a aac -ac 2 \
  -f hls -hls_time 6 -hls_flags temp_file -hls_segment_filename 'o/%d.ts' o/index.m3u8 2>&1 | grep -v frame= | tail -25
ls -la o; test "$(ls o/*.ts | wc -l)" = 3
ffprobe -v error -show_entries stream=codec_name,profile,pix_fmt,width,height -of csv=p=0 o/0.ts
