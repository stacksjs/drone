# Same maize image, two sampling grids

The two RGB images derive from validation frame 2023-06-15_0462 in
[WeedsGalore](https://doidata.gfz.de/weedsgalore_e_celikkan_2024/).
Credit to Ekin Celikkan, Timo Kunzmann, Yertay Yeskaliyev, Sibylle
Itzerott, Nadja Klein and Martin Herold, 2024. These derivatives use
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Source ZIP SHA-256
`5d8395c274d990cd8fbfa728445f65c398be2b5d777bd5145eb9ae5ca4d9b68c`.

Decode the three 16-bit planes with the repository's ts-images codec
to 8-bit values. From zero-based origins (4, 6) and (4, 1), respectively,
average each channel over non-overlapping 10 by 10 source pixels, round
to the nearest integer and drop incomplete boundary pixels. Both files
use the same scene. The two exposure times, controls, field coordinates
and scale are synthetic. There was no measured crop loss or repeat flight.
Both sets of control coordinates share a 1 mm shift to avoid placing
samples exactly on pixel boundaries.
