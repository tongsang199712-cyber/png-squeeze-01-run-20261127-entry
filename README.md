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
3. **Filter search**: one fused pass — per row, all five PNG filters are
   scored by bit-length cost in a single sweep and the best is kept.
   (Round 1 ran three filter schemes with a level-9 probe deflate each and
   timed out in the 60 s sandbox; this version keeps the same idea at a
   fraction of the cost.)
4. **Deflate**: one zlib level-9 pass, plus an own optimal-parse deflate
   (zopfli-style: hash-chain matches capped at 16 candidates, DP over a
   short candidate-length list, one Huffman-length iteration, 1 MiB
   blocks), keeping whichever stream is smaller and round-trips exactly.
   Palette images try both palette orders with filter+zlib only, then run
   the optimal parse once on the winner.

## Practice-set result (kit scorer)

- **Score 655,022 / 1,000,000** (round 2, speed fix), passed, 8/8 answered,
  pixel-exact. Round 1 scored 657,872 with the slower build.
- Per instance: i001 653,954 · i002 653,672 · i003 686,384 · i004 652,188 ·
  i005 672,225 · i006 699,208 · i007 562,399 · i008 660,143.
- House baseline (fixed-paeth) practice score ≈ 420,000.
- Whole 8-image set runs in ~22 s locally per run (limit 60 s); two runs
  produce byte-identical outputs.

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
