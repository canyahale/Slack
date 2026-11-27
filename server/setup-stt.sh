#!/bin/bash
# One-time STT setup: download + build whisper.cpp and the tiny model for
# local offline speech-to-text. Run from the server/ directory.
set -e
cd "$(dirname "$0")"
mkdir -p stt && cd stt
if [ ! -f whisper.cpp-1.9.6/build/bin/whisper-cli ]; then
  echo "Downloading whisper.cpp v1.9.6 source..."
  curl -sL -o whisper-src.tar.gz https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v1.9.6.tar.gz
  tar xzf whisper-src.tar.gz
  (cd whisper.cpp-1.9.6 && make -j4 > ../build.log 2>&1)
  echo "whisper-cli built."
fi
if [ ! -f ggml-tiny.bin ]; then
  echo "Downloading ggml-tiny.bin model (~75 MB)..."
  curl -sL -o ggml-tiny.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin
fi
echo "STT ready: whisper-cli + ggml-tiny.bin"
