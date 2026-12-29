#!/usr/bin/env bash
# Run from rebuild.py in a new directory. All sources are verified before extraction.
set -euo pipefail
export LC_ALL=C
export SOURCE_DATE_EPOCH=1795996800
jobs="$1"
target=x86_64-w64-mingw32
prefix="$(cygpath -am prefix)"
export PKG_CONFIG_PATH="$prefix/lib/pkgconfig"
export PKG_CONFIG_LIBDIR="$PKG_CONFIG_PATH"
export CC="$target-clang" AR="$target-ar" RANLIB="$target-ranlib"
unset CFLAGS CXXFLAGS CPPFLAGS LDFLAGS LIBRARY_PATH CPATH C_INCLUDE_PATH

mkdir -p prefix/lib/pkgconfig prefix/include
for name in zlib x264 dav1d ffmpeg; do
    mkdir "$name"
    tar -xf sources/"$name"-*.tar.* -C "$name" --strip-components=1
done

(
    cd zlib
    make -f win32/Makefile.gcc -j"$jobs" PREFIX="$target-" libz.a
    cp libz.a ../prefix/lib/
    cp zconf.h zlib.h ../prefix/include/
)
(
    cd x264
    ./configure --host="$target" --cross-prefix="$target-" --prefix="$prefix" \
        --enable-static --disable-cli --disable-opencl
    make -j"$jobs" install-lib-static
)

meson setup dav1d-build dav1d --buildtype=release --default-library=static \
    --prefix="$prefix" --libdir=lib --wrap-mode=nodownload \
    -Denable_tools=false -Denable_tests=false -Denable_examples=false -Denable_docs=false
meson compile -C dav1d-build -j "$jobs"
meson install -C dav1d-build --no-rebuild
pkg-config --static --modversion x264 dav1d

(
    cd ffmpeg
    ./configure --arch=x86_64 --target-os=mingw32 --enable-cross-compile \
        --cross-prefix="$target-" --cc="$target-clang" --cxx="$target-clang++" \
        --pkg-config=pkg-config --pkg-config-flags=--static \
        --extra-cflags=-I../prefix/include --extra-ldflags="-L../prefix/lib -Wl,--no-insert-timestamp" \
        --disable-autodetect --enable-static --disable-shared --disable-network \
        --disable-doc --disable-debug --disable-ffplay --disable-ffprobe \
        --disable-devices --enable-indev=lavfi --enable-w32threads \
        --enable-gpl --enable-version3 --enable-libx264 --enable-libdav1d --enable-zlib
    make -j"$jobs" ffmpeg.exe
)
cp ffmpeg/ffmpeg.exe ffmpeg.exe
./ffmpeg.exe -version
