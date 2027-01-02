#!/usr/bin/env bash
# Run against an extracted plugin in a disposable session workspace.
set -eu
compiler="$(realpath "$1/compile.mjs")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"
printf 'A = dir 110\nB = dir 210\nC = dir 330\nA--B--C--cycle / blue\n' > figure.tsqx
TSQX_TRANSPILER_BACKEND=typescript TSQX_STANDALONE=1 node "$compiler" figure.tsqx
pdfinfo figure.pdf | grep -Eq '^Pages: +1$'
pdftocairo -svg figure.pdf figure.svg
grep -q '<path' figure.svg
pdftocairo -png -singlefile -r 900 -transp figure.pdf figure
python3 - <<'PY'
import struct
from pathlib import Path
png = Path('figure.png').read_bytes()
assert png[:8] == b'\x89PNG\r\n\x1a\n'
assert png[25] == 6  # RGBA
assert min(struct.unpack_from('>II', png, 16)) > 1000
assert struct.unpack_from('>IIB', png, png.index(b'pHYs')+4) == (35433,35433,1)
PY
