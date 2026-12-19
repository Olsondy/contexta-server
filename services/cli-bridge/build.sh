#!/bin/sh
set -eu

cd "$(dirname "$0")"
mkdir -p dist

for target in windows/amd64 linux/amd64 linux/arm64 darwin/arm64; do
    os=${target%/*}
    arch=${target#*/}
    binary="dist/cli-bridge-${os}-${arch}"
    if [ "$os" = windows ]; then
        binary="$binary.exe"
    fi
    CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -o "$binary" .
    printf '%s\n' "$binary"
done
