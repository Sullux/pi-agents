#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_SRC="$(cd "$SCRIPT_DIR/../bin" && pwd)"
BIN_DEST="${1:-${PAGE_BIN_DIR:-$HOME/.local/bin}}"
mkdir -p "$BIN_DEST"
for f in "$BIN_SRC"/*; do
  [ -f "$f" ] || continue
  name="$(basename "$f")"
  ln -sf "$f" "$BIN_DEST/$name"
  echo "Linked $BIN_DEST/$name -> $f"
done
