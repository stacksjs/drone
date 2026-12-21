# Managed dataset resource qualification

This is a source derivation for the current qualified encoder/runtime. The existing managed 32 MiB check still includes the manifest. Under the pinned current profile an admissible source cannot reach that check's numerical boundary because a tighter bound applies first.

The replay change in [fa1f352](https://github.com/stacksjs/drone/commit/fa1f352) preserves the canonical writer, byte and node limits, capture formats and renderer. It exposes the string that already matched full deterministic replay. Qualification compares that exact string plus one LF with the managed recording under both distance models. On macOS ARM64 with the pinned Bun version, the 10 and 100 second nominal runs under both models matched the prior writer across all 206 rendered files and four manifests by SHA-256. The size proof below still applies independently of those examples.

## Source pixels constrain derivative size

Let S be the canonical UTF-8 source size, C the accepted capture count and N the sum of capture width*height across those captures.

- [`evidence.ts`](https://github.com/stacksjs/drone/blob/main/resources/functions/drone/public-safety/evidence.ts) publicSafetyRecordingData permits S<=16,777,216. `validatePublicSafetyRun` requires exact deterministic replay, so arbitrary short/fabricated image arrays are not admissible.
- [`mapping/runtime.ts`](https://github.com/stacksjs/drone/blob/main/resources/functions/drone/mapping/runtime.ts) limits accepted captures to 256 and generates fixed `photo-0001` IDs. [`camera.ts`](https://github.com/stacksjs/drone/blob/main/resources/functions/drone/public-safety/camera.ts) renders one Uint8 RGBA plane, one Uint16 thermal plane and one Uint8 support plane of width*height. It sets every alpha byte 255 before ray/privacy decisions. [`runtime.ts`](https://github.com/stacksjs/drone/blob/main/resources/functions/drone/public-safety/runtime.ts) joins each accepted visible frame to exactly one numeric capture.
- In canonical source, the visible RGBA array alone needs at least 10N+C ASCII bytes: at least 6N decimal digits (three RGB values each at least one digit, plus three-digit 255 alpha), 4N-C commas and 2C brackets. Thermal and support each need at least 2N+C (one digit, commas, brackets). Thus S>=14N+3C, even ignoring every other field and any duplicate planes.
- Consequently N<=floor(16,777,216/14)=1,198,372. The separate source node budget tightens this further, but is unnecessary for this conservative proof.
- [`planner.ts`](https://github.com/stacksjs/drone/blob/main/resources/functions/drone/public-safety/planner.ts) requires width >= 16. Therefore total row count H<=N/16. All filtered PNG bytes U=4N+H are <=4N+ceil(N/16)=4,868,387.

## Exact installed PNG path and compression bound

`ts-images@0.2.40` converts the eight-bit image to four-channel bytes in
`dist/chunk-927azahd.js`. Its encoder in `dist/chunk-n4qeg0v6.js` loads the
installed `@stacksjs/ts-png@0.1.11`. The renderer sets hasAlpha to true,
so input and output color types are both 6 and compression level defaults
to 9. The synchronous packer uses 8-bit RGBA, a single filter byte per row,
node:zlib deflateSync with strategy 3, no gamma, dictionary or custom metadata,
and exactly one IHDR, IDAT and IEND chunk. PNG framing contributes 57 bytes
per image. The qualification checks module resolution and hashes and verifies
the chunk layout and inflated length of every sampled PNG across all three survey models.

With Bun 1.4.4 on macOS ARM64, the SHA-256 values of 206 rendered files and
four manifests matched a frozen installation of 160884b for 10 and 100
simulated seconds under both models. This comparison checks the existing
8-bit writer. The [16-bit reader change](dependency-source-releases.md#png-sample-depth)
affects a different path.

Qualified Bun 1.4.4, revision `38afee6c84fcf48c0edb2466aa4b27d287a59c30`, reports zlib commit `12731092979c6d07f42da27da673a9f6c7b13586`. Its pinned [build source](https://github.com/oven-sh/bun/blob/38afee6c84fcf48c0edb2466aa4b27d287a59c30/scripts/build/deps/zlib.ts) is byte-identical to the previously qualified 1.4.3 build definition. The [native binding](https://github.com/oven-sh/bun/blob/38afee6c84fcf48c0edb2466aa4b27d287a59c30/src/runtime/node/zlib/NativeZlib.rs) still calls deflate. The [node:zlib synchronous path](https://github.com/oven-sh/bun/blob/38afee6c84fcf48c0edb2466aa4b27d287a59c30/src/js/node/zlib.ts) retains default window/memory settings and Z_FINISH. Comparison with 1.4.3 found changes to asynchronous buffer/flush handling, without changing this synchronous encoder path. No custom flush is supplied here.

The exact [zlib-ng deflateBound implementation](https://github.com/zlib-ng/zlib-ng/blob/12731092979c6d07f42da27da673a9f6c7b13586/deflate.c#L604) supplies the conservative compressed bound u+ceil(u/8)+ceil(u/64)+11 for a zlib-wrapped stream, broader than the default-parameter bound. These qualified arm64/x64 builds do not use the IBM DFLTCC hook. Summing per-image rounding generously adds at most 2C. Including PNG framing, all PNGs are bounded by U+ceil(U/8)+ceil(U/64)+70C, which is 5,570,925 bytes at the independent maxima U=4,868,387 and C=256. Thermal/support add exactly 3N=3,595,116 bytes.

These are valid worst-size bounds of the actual encoder path, not a claim that compression ratio is favorable on the sampled scene.

## Other managed bytes, including manifest

The recording file is S+1 for its newline. README is a fixed 1205-byte literal in the pinned renderer; allocate a generous 4096 bytes.

The manifest has the exact fixed object shape in [`export.ts`](https://github.com/stacksjs/drone/blob/main/resources/functions/drone/public-safety/export.ts), at most 256 image records and 770 data-file records (3C+recording+README; the manifest does not recursively include itself). Image/file strings are generated ASCII paths/IDs or fixed enums/constants, <=256 characters; retention and incident IDs are canonical ASCII <= 64 and expiry exactly 24 characters. SHA strings are 64 ASCII bytes. All manifest quantities are nonnegative safe integers; replacing each with Number.MAX_SAFE_INTEGER dominates its decimal representation. Replacing every other string with 256 unescaped ASCII characters, booleans with false, SHA strings with 64 characters, and arrays with their maximal counts gives 618,273 UTF-8 bytes under the exact pretty JSON shape. The executable proof verifies that shape against an actual valid rendered recording. Allocate a generous 1,048,576 bytes instead. There are no arbitrary notes, config trees, filenames, extra fields or source planes in this manifest.

Therefore all managed files including manifest are bounded by:

    16,777,216 + 1 recording newline
    + 4,096 README allowance
    + 1,048,576 manifest allowance
    + 5,570,925 PNG allowance
    + 3,595,116 thermal/support allowance
    = 26,995,930 bytes

This is 6,558,502 bytes below 33,554,432. Exact 32 MiB and 32 MiB+1 valid managed replays are unreachable for this qualified profile. The production 32 MiB guard is a conservative second guard, not an observed acceptance boundary. The source's exact 16 MiB/+1 canonical boundary and actual 256/257 ACK boundary are separately exercised. The 32 MiB/770-file native benchmark only measures synchronous FS workload; it is not the basis of this proof.

## Reproducibility and scope

The farm camera replay and sortie planner in `3a6d701` and `3d5690c` moved
trigger spacing, mission construction and capture limits out of the survey
loop. The loop still allows one pending request, checks the 256-frame
limit before issuing another and appends a frame only on a matching
acknowledgment. Separate sorties do not share one managed recording.
The proof now checks the shared limit directly and pins all three helpers
alongside the loop. Neither a different trigger time nor an earlier
mission timeout can increase the per-recording cap.

On macOS ARM64 with Bun 1.4.4, nominal 10 and 100 second runs under both
distance models produced 1 and 32 captures respectively. Comparing
`135e125` and `39b0cca` by path and SHA-256 matched all 206 files and
four manifests. The executable proof reproduced the 26,995,930-byte
upper bound including the manifest.

The climb and descent budget introduced a third survey model. To check
compatibility, replay 10 and 100 second nominal recordings made with
`fca54cff` (untagged scaled and direct) and `a95589ed` (scaled with vertical
travel). Before `fe6c8706`, interrupted runs stored the last mission event
instead of `simulation-time-limit`. Replay derives that event from the
simulated trace and still requires canonical equality of the entire run.
All six comparisons matched 309 files by path and SHA-256 plus six manifests.
The three models retain the same capture limit and 26,995,930-byte bound.

Run `bun scripts/qualify-public-safety-managed-budget.ts` from the checkout. The
script renders a real valid collection, verifies the manifest shape and conservative
arithmetic, and asserts the qualified Bun/zlib/ts-images versions and relevant source
hashes. It performs no managed publication or deletion. It is an explicit qualification
command, not a test of invented boundary recordings.

The derivation was initially independently reviewed and reproduced on Bun 1.4.3.
The 1.4.4 requalification compares the pinned compression sources and repeats the
executable proof on the actual runtime. Its guard also pins the exact Bun revision
and arm64/x64 architecture. CI runs this proof on the frozen application graph.
The survey arithmetic change in `5ae15da` changes plan reconstruction and
task timeouts. It can affect which frames are collected. The 256-frame cap,
four-digit capture IDs, RGBA size checks and thermal joins still apply to
every accepted frame. The bound uses those limits independently of flight
duration, pose, target rounding and pixel values. The ARM64 qualification
reproduced the 618,273-byte manifest bound and 26,995,930-byte total.

The executable check renders both v1 arithmetic profiles and verifies the
same manifest shape and README allowance for each. One accepted replay
produces one recording and one set of derivatives. The arithmetic choice
adds no source fields or output files and preserves all the bounds above.

The sampled recordings and separate native 32 MiB filesystem workload are corroborating evidence;
they do not establish the bound above. Future encoder, runtime or profile changes must
re-establish the proof or qualify a reachable managed boundary before updating the
script's assertions. The production byte guard continues to enforce its declared cap.
No hardware, power-loss or blocking-time guarantee follows.

## Survey exposure integration

[33d7886](https://github.com/stacksjs/drone/commit/33d7886) adds an optional
version 2 survey renderer. The public-safety runtime provides its own
camera factory. The survey runtime rejects a readout setting with a custom
camera factory, and the managed replay keeps version 1. The qualification
checks the version and absence of readout fields on the survey and its
captures. The image count ceiling, identifier format, numeric joins,
canonical encoding and PNG writer are unchanged.

On Bun 1.4.4 on macOS ARM64, nominal 10 and 100 second recordings under
both distance models matched the preceding revision f2e09d1 by SHA-256
for all 206 files and four manifests. Independent of those samples, the
source and compression bounds still give 618,273 bytes for the manifest
and 26,995,930 bytes total.

## Larger farm rasters and campaign scheduling

The [640 by 480 mapping mode](https://github.com/stacksjs/drone/commit/0e3ba251)
changes which survey images can be collected. The managed incident planner
still requires both dimensions to be at least 16 and at most 65,536 pixels
in total. It installs a custom camera, so the mapping runtime also excludes
the larger midpoint mode. The cached body rays in the midpoint renderer
do not enter the incident renderer. The latter still writes opaque RGBA,
one thermal value and one support byte per pixel.

The flight limit is now the minimum of 256, 512 and the number of raw RGBA
frames fitting in 64 MiB. At 65,536 pixels, each frame consumes 262,144
bytes and exactly 256 fit. Smaller frames cannot raise the 256 ceiling.
The larger farm mode fits 54 raw frames. Neither case changes the maximum
file count or the canonical source bound above.

The managed planner calls the single-survey recording path. The executable
check rejects campaign-only splitting, landing dwell and simulation
arithmetic options for each of the three replay models. It accepts a
256 by 256 calibration and rejects 257 by 256 and 640 by 480 at the
incident raster check. The scaled distance computation now uses a shared
helper. The direct computation still sums squares and takes a square root.
The pose calculation retains its original norm when no campaign arithmetic
is selected. The exposure helper narrows its input type to the configuration.

On macOS ARM64 with Bun 1.4.4, nominal 10 and 100 second runs in the scaled,
legacy-scaled and direct models reproduced all 309 file digests and six
manifest digests from [49ae5ecb](https://github.com/stacksjs/drone/commit/49ae5ecb).
The size derivation remains independent of those samples. The executable
check returned 618,273 bytes for the manifest bound and 26,995,930 bytes
for the managed dataset including its manifest.
