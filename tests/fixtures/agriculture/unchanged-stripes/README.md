# Unchanged synthetic stripes

A negative control for #130. On a 600 by 600 grid of 2.5 mm squares start
with RGB (100,100,100). Set green to 185 where 210 < x < 390 and
(x + y) modulo 49 is below 15, using zero-based indices. Average complete
25 by 25 boxes in each channel, rounding to nearest, at origins (14,14),
(2,14), (14,2). These are the same stripes at different pixel grid offsets.
The central 1,200 mm square contains eight cells per side. Four controls
and five separate checks use ideal coordinates. No farm data is included.

Before the pixel reuse check, a patch grew from five cells to six with
zero measured landmark shift. The source pattern never changed.
