[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/tongsang199712-cyber/png-squeeze-01-run-20261127-entry/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/tongsang199712-cyber/png-squeeze-01-run-20261127-entry/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

# png-squeeze-01-run-20261127 — Lossless PNG Squeezer

A single self-contained TypeScript program (Node 22 built-ins only) that
re-encodes 1280×720 RGBA screenshots as the smallest possible PNG,
losslessly — every pixel's red, green, blue and alpha decode exactly,
including fully transparent pixels' colours.

## How it works

1. **Decode** the stored input PNG to RGBA (all colour types, bit depth 8).
2. **Pick the smallest faithful representation**: palette (≤ 256 colours,
   with tRNS when alpha varies), grey (type 0 opaque / type 4 with alpha),
   RGB (opaque), or RGBA.
3. **Filter search**: per row, try three schemes — minimum |signed byte|
   sum, minimum bit-length cost, all-Paeth — and keep the one whose
   zlib level-9 probe is smallest.
4. **Deflate**: zlib level 9 (memLevel 8, strategies 0/1), plus an own
   optimal-parse deflate (zopfli-style: hash-chain matches, DP over
   candidate lengths, two Huffman-length iterations, 1 MiB blocks),
   keeping whichever stream is smaller and round-trips exactly.

## Practice-set result (kit scorer)

- **Score 657,872 / 1,000,000**, passed, 8/8 answered, pixel-exact.
- Per instance: i001 654,052 · i002 668,067 · i003 690,666 · i004 655,192 ·
  i005 672,582 · i006 699,258 · i007 562,544 · i008 660,615.
- House baseline (fixed-paeth) practice score ≈ 420,000 — about 57% better.
- Whole 8-image set runs in ~35 s (limit 60 s); two runs produce
  byte-identical outputs.

## Run it

```sh
node main.ts
```

Reads `/input/<id>/image.png`, writes `/output/<id>/image.png`
(`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the paths).
No network, no clock, no randomness.

## Entry

- Competition: `png-squeeze-01-run-20261127` on make.fun — "Squeeze
  screenshots into the smallest PNG" ($100 pot).
- Program: `main.ts` at the repository root (Node 22, stdlib only).
- License: MIT.
