#!/bin/sh
# Builds ffmpeg with Raspberry Pi hardware HEVC decoding for the aarch64 add-on image.
# Alpine's ffmpeg has no V4L2 Request API support, which the Pi 5 decoder (rpi-hevc-dec) needs.
# v4l2-m2m is enabled because the request code links to its pixel format table.
# Run inside alpine on arm64: build.sh <output directory>
set -eu
COMMIT=3d2e4f437aa9b4895de92d1175e3bd2a525d1df1   # jc-kynesim/rpi-ffmpeg test/9.0.3/main
OUT=$1
apk add --no-cache build-base bash git nasm pkgconf linux-headers perl patchelf \
  eudev-dev libdrm-dev x264-dev zlib-dev
mkdir -p /build/src && cd /build/src
git init -q .
git fetch -q --depth 1 https://github.com/jc-kynesim/rpi-ffmpeg.git "$COMMIT"
git checkout -q FETCH_HEAD
# Decode into ordinary cached memory. Without this the decoder needs a Raspberry Pi OS udev link (vidbuf_cached) or the
# small CMA area, and otherwise falls back to uncached buffers that are slow to read. The Pi 5 decoder has an IOMMU.
sed -i 's#^        "/dev/dma_heap/vidbuf_cached",$#&\n        "/dev/dma_heap/system",#' libavcodec/v4l2_req_dmabufs.c
git diff --stat
[ "$(grep -c '"/dev/dma_heap/system"' libavcodec/v4l2_req_dmabufs.c)" = 1 ]
./configure --prefix=/build/install --extra-version=atlasmedia-rpi \
  --arch=arm64 --extra-cflags='-mcpu=cortex-a76' --enable-gpl --enable-version3 \
  --disable-autodetect --disable-doc --disable-ffplay --disable-debug --disable-shared --enable-static \
  --disable-indevs --disable-outdevs \
  --enable-zlib --enable-libx264 --enable-libdrm --enable-libudev --enable-sand --enable-v4l2-request --enable-v4l2-m2m \
  || { tail -60 ffbuild/config.log; exit 1; }
grep -E 'CONFIG_(HEVC_V4L2REQUEST_HWACCEL|V4L2_REQUEST|SAND|V4L2_REQ_HEVC_VX) ' config.h config_components.h
grep -q '#define CONFIG_HEVC_V4L2REQUEST_HWACCEL 1' config_components.h
make -j"$(nproc)" >/build/make.log 2>&1 || { tail -60 /build/make.log; exit 1; }

# Ship the few libraries it links to beside it, so a newer Alpine base image cannot break it.
D=/build/ffmpeg-rpi
mkdir -p $D/lib
cp ffmpeg $D/ && strip $D/ffmpeg
ldd $D/ffmpeg
ldd $D/ffmpeg | awk '$3 ~ /^\// && $1 !~ /musl/ {print $3}' | sort -u | while read -r l; do cp -L "$l" "$D/lib/$(basename "$l")"; done
patchelf --set-rpath '$ORIGIN/lib' $D/ffmpeg
for l in $D/lib/*; do chmod u+w "$l"; patchelf --set-rpath '$ORIGIN' "$l"; done
cp COPYING.GPLv3 $D/
printf 'ffmpeg: https://github.com/jc-kynesim/rpi-ffmpeg commit %s, with the one-line change in the build script\nBuild script: tools/ffmpeg-rpi/build.sh in https://github.com/jfle/Nemesis-Server\nBundled libraries: Alpine %s packages\n' \
  "$COMMIT" "$(cat /etc/alpine-release)" > $D/SOURCE.txt
apk list -I 2>/dev/null | grep -E '^(x264-libs|libdrm|eudev-libs|zlib|musl)-' >> $D/SOURCE.txt
mkdir -p "$OUT"
tar -C /build -czf "$OUT/ffmpeg-rpi-aarch64.tar.gz" ffmpeg-rpi
cd "$OUT" && sha256sum ffmpeg-rpi-aarch64.tar.gz | tee ffmpeg-rpi-aarch64.tar.gz.sha256
