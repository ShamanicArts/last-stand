# `lab shimmer`

What is thinner than a pixel or two in every place as the player walks and strafes past it (`page/shimmer.ts`): from
play, thin bright strands by a tree near the village square popping in and out as the camera strafes, and a pale
pole changing its length, by day and dimmer by night, on main and with the highlights' anti-aliasing alike: not a
highlight, but what of a thing covers a pixel.

```bash
npm run lab -- shimmer --places square-day                       # a place's walks, the offenders ranked
npm run lab -- shimmer --places square-day --walks eyes-strafe-0 # one walk
npm run lab -- shimmer --parts fence                             # these parts alone, none chosen
npm run lab -- shimmer --canary                                  # a slit 2 mm wide before each walk, to be caught
npm run lab -- shimmer --ab                                      # against origin/main
```

**Its places and walks** are `lab sparkle`'s (`page/sparklePlaces.ts`): the clock stands still, the hero and the
folk are hidden, and the camera alone moves a walk's step a frame.

**What it does.** A part is what a place is made of by name (the palisade's logs and tips are `fence`, a tree kind's
bark or leaves one part a kind). Each frame is drawn with every part and once more with a part hidden, and the
difference between the two, pixel by pixel, is how much of the part each pixel shows (`page/thinPixels.ts`, unit
tested). Along every row and column, a dip in that difference one or two pixels wide is a **slit** (what lies behind
showing through a gap in it), and a peak one or two wide a **strand** (a pole, a twig), each weighed by its depth or
height against the pixels either side. Read as a dip rather than as pixels the part covers or doesn't, because depth
of field blurs what is near: a board 4 m ahead was blurred over its slit, and the slit read nothing as coverage. A
slit or a strand is a line: a thin pixel counts only where at least 5 of the 7 pixels along it are thin too, one aside
allowed (`RUN_LEAST`, `RUN_SPAN`). The stair of an edge and the point of a notch are thin for a pixel or two
alone, and every silhouette has them: counted, the palisade's tips read as much as its slits had once the slits were
backed.

A part's thin light is summed in squares of the screen 32 px a side, and the part is judged by its worst square with
`lab sparkle`'s judge (`page/sparkleJudge.ts`: a flicker over 0.5, or more than 4 blinks a walk). Judged whole, the
palisade round the screen (a few slits popping among thousands of steady edges) flickered 0.04 of its light; in
squares of 128 px, 0.2; in squares of 32 px, 0.62.

**Choosing the parts.** A frame drawn and read whole costs some 60 ms, and a place has some 45 parts, so the whole
walk can't be read for each. Every part is read first over three runs of three frames (round frames 20, 45 and 70),
and only those that change (a square's flicker of 0.25 or more, at least `LEAST_LIGHT` of light) are read over the
whole walk, at most 8 a walk. `--parts` names them instead.

**The engine shows a mesh's `visible` a frame late.** A part hidden and drawn at once is still drawn, so every part
read the same light as the part before it. Each read draws a frame first and reads the one after (`settledFrame`).
The square's curbs were once kept out of what it hides, taken for never drawn again once hidden and shown: read a
frame after each switch they come back like every other part (`lab village --only curbsShownAgain` holds them to
it).

**The canary** stands a dark unlit board 8 m wide 4 m ahead of each walk's middle, of slats with slits 2 mm wide
between them every 8 cm, and a white panel 25 cm behind. It must be ranked as shimmering. A single slit crossed a
32 px square in a few frames of the strafe, and no square read light enough to judge it.

**What it read.** On main by day on the square through the eyes (`eyes-strafe-0`) the palisade read a flicker of
1.27, 9 blinks, light 4.3: the pale strands by the trunks in the middle strip, the slits between its round logs and
the wedges where two lean apart, a few centimetres wide 21 m away, where a pixel is some 2 cm. Backed between its
logs (`palisadeBacking` in `village.ts`), 0.91, 0 blinks, light 1.1, the strands gone. What it still ranks
there, the palisade among it, is the edge of one thing against another and the leaf cards cut out at half their
alpha (the wood's Oak and Ash, the village's still parts): the frame's own aliasing, which High had no
multisampling against (WebGPU's 1 or 4 samples: its 2 were drawn as one). With 4 samples and the cut-outs' edges
covering a share of them (Bulwark's `cut_mask`), the Ash's leaves (1.07 of flicker, 11 blinks) and the Oak's on
the strafe at 90° (0.74, 10 blinks) no longer shimmer, and 8 parts are ranked where main ranks 9 over the square's two
eyes strafes. So the command fails on main and still: judge a change by its part's line, `--parts`, and its
strips.

**Its pictures.** As `lab sparkle`'s: a fixed strip round the screen's middle, and the worst part's six frames round
its worst square, four times their size. Each side's worst square is its own, so `--close x,y` pictures each walk's
frames 40 to 45 round one point of the screen as well (shares of its width from the left and its height from the top),
four times their size, the same box on every side: one place to hold against another commit's.
