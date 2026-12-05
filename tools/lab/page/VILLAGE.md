# The village's checks

What was learned writing the checks of `lab village` (`page/village*.ts`), one bullet a module, moved out of
[`AGENTS.md`](AGENTS.md) as it neared 60k characters. The rules there hold here: each note in its alphabetical
place, never at the end.

<!-- sorted -->
- `villageBloomLow.ts`: the bloom's pixels are the engine's own sizes at the share it was told (`Levels.now`'s
  `bloomSent`, Bulwark's post.rs), the bloom taken out by `rust.bloom`: it read three's bloom passes, 0 pixels both
  ways. Low's level switched in play makes its plain set aside (`plainSet.ts`), 72 pipelines, waited for with frames
  drawn (the switch begins as a frame tells the engine the level); and what a view first draws at Low asks for its
  own, so the bloom's switches are counted from a frame of each view on.
- `villageCapitalAfterThinning.ts`: from play, "sometimes column top foundation shows in the front... after looking at it from behind a column (with thinning)": he walks behind a hall column till it's thinned and back into the aisle, the camera drawn out and looked up, and points on each shaft's front just under its capital are read with the capitals shown and hidden, every third frame of 150. A far column's capital lay over a near shaft at all 45 points in frames 3 to 18: the room's columns are merged by their parts (every shaft one record, every capital another), the kind's depth is let go as it thins (`fadeWhole`), and the depth twins the game makes for what stays whole (`depthOfWhatStaysWhole`) write no colour, which the engine draws as casters alone, so nothing wrote the columns' depth and their records' order chose. Bulwark now writes a column's whole pixels' depth at the head of the scene's pass, its ghost's not (`UNDER_LAYERS`, set in every view, `rust.columnsUnder`); its canary is that switch off. Kept by the game instead (the columns' depth written as they thin), the column hiding him wrote its ghost's depth too, and the brazier behind it went out of the frame: what's behind a ghost must still show.
- `villageCurbsShown.ts`: every frame is drawn at one moment, never stepped between (`drawFrame` draws without the
  game's clock moving): stepped 15 frames between the reads, the clouds' shadows, the grass and the water moved 0.7
  Mpx of the frame from above, and the curbs read 81% off with every one of them drawn.
- `villageDaisOpens.ts`: in the hall it reads the heroes' pieces cast from fewer triangles in its frame (the engine's
  `casters`) and no mesh the shadow map alone draws shown: it drew three's shadow map to make his shadow cast as one
  again, which three's WebGPU renderer and the engine never do, and stopped there.
- `villageFiresAfterColumn.ts`: from play, "hall torches briefly disappear after going behind a column, they show up 1-2sec after" ("big torches too", "braziers"): each flame's fewest bright pixels over 150 settled frames from the aisle, then each frame as he walks back out from behind a column, a flame judged only wholly in frame and in plain sight (no column's box nor his on the ray to it) and gone after 6 dark frames running (their flicker leaves single dark frames on their own). Not reproduced here at any level, cold or warm: read from the aisle, where no column hides him, it never met the cause, a column fading to its ghost before him writing its depth for its first half second (`villageGhostShowsBehind.ts`). It stands as a guard, its canary a flame hidden for 40 frames.
- `villageGhostShowsBehind.ts`: from play, "column disappears briefly, when behind other columns... fire disappears
  too". The room's columns fade to their ghost over the shoulder as one (`fadeWhole('hallColumn')`, eased to 0.4 in
  about a second), and kept their depth until 0.3 (`DEPTH_LET_GO`, the walls' rule for the fog): for some 28 frames a
  column thinning before him wrote its depth, and what blends behind it was gone, the far columns in its own merged
  mesh and the torches' flames. The checks that stood him by a column read it settled, or came from a stand where a
  column already hid him (the share one for all of them), and never saw a fade: each stand now begins in the aisle,
  the columns whole, and is read at frames 3 to 33 of the fade and once settled. A marker of the lab's own and each
  flame behind the column alone are read through the columns against the same moment with them taken out (a share of
  a flame's box read nothing: a flame fills little of it). The room's columns are merged by material, so a far column
  can't be taken out alone: the marker stands for it. On the branch before the fix 6 flames read 0 of their pixels at
  frames 3 to 27, none at 33; `--canary` has the columns write their depth throughout.
- `villageGrassLow.ts`: its first High reading came back short in the suite (84582 and 526434 vertices first, 76494 and 635304 back on High), blamed in turn on the zoom and on pipelines still compiling. It was the engine's count read back stale (`grassCount.ts`). A switch that compiles names each pipeline: after `portalReturn` the switch to Low compiled 6 of the plain levels' lit pipelines, which Bulwark had dropped and asked for again (`src/engine/pipelinesKept.ts`).
- `villageHallCull.ts`, `villageStillHeroes.ts`, `villageSweep.ts`: a frame is counted by the engine's own stats
  (`countedFrame`: its scene's draws and triangles, the meadow's blades among them): it was three's draws round
  `renderBufferDirect`, which three's WebGPU renderer hasn't got, and all three stopped there. The sweep's budgets were
  read again so; the switches (`materialSwitches`, `programSwitches`) stay 0. The still heroes' frames hold the sun's
  turns off (`rust.shadowTurns` 0): kept every other frame, the frames merged and apart differed by 0.5 to 1.1% with
  the heroes the same to the pixel close. Stood on the square with the heroes warm and both standing, the game never
  merged them under the engine (0 merged meshes; merged by the check's own `standHeroes`, 48 draws fewer): the merge
  was off by default (`stillAsOne.on`, WebGL's alone, left off as WebGPU's own `drawAsOne` went), and the check's
  noon passed only as its midnight reading's clean-up switched it on. A hero never merged is said with why
  (`stillSaid`: shown or hidden, the merge's state, how often and why it was let go, merging held off).
- `villageHeroesStand.ts`: the building behind the lobby is timed by the browser's clock (`perfClock`): by the lab's, standing still in a frame, every frame built its most pieces and none was ever named the slowest. A failure names the slowest frame's parts as the game timed them (`lastFrameParts` in `src/perf/frameParts.ts`), which found the engine's check of its frame (`lab.ts`).
- `villageHeroInView.ts`: the hole open and shut are each drawn with the sun's map drawn that frame (`rust.shadowTurns` 0, a frame drawn first): kept between turns, two frames back to back differed by 0.06% with no hole changed, and the stair's cheek, held to 0.05%, failed in the suite. Held for the whole check, his share shown behind the fountain and a portico column fell under its least: held for that reading alone.
- `villageOrderSteady.ts`, `blendedOverlap.ts`: a frame's `pixels` are floats of white, 0 to 1 (`readCanvas`): compared as levels of 255 no pixel ever differed, and a pair that shared a third of the frame read none, so the check proves its pixel test first (the room's plinths through a ghost) or throws. The frames compared are drawn at one moment of the game, with the eye's adaptation and the sun's shadows held: a game frame between them moved the torches' flicker, and a record hidden took its shadow and the eye's light with it, and a third of the frame changed either way. Pairs are judged by their pixels, not their boxes on the screen: by boxes, main read 134 pairs, the portico's columns behind the front wall and two windows across the room among them, none of which shared a pixel. Its stands are the hall's: the square, the cottages and the rooms read nothing in a sweep of 136 places, 9 minutes a side. A hall column, under the layers in every view now, is sorted before the rest of the thinned (`Sorted.under`), and its whole parts share no pixel: the pixel test looks beside a column first, where it's a ghost, and needs `LEAST_SHARED` (94 there; the aisle's 1981 were a plinth over a whole shaft).
- `villageSeenPast.ts`: a portico column's ghost is read with the hall's roof and beam out of its three frames (`OVER_THE_COLUMNS`) and the sun's shadows held off (`rust.shadows = 0`, as in `blendedOverlap.ts`): hiding the column in `none` also lifted its shadow off the wall behind it, making the smooth ghost over the shadowed wall read `0.23` against the unshadowed wall's `0.27` (`10%`) instead of its true `31%` ghost share. `capitalOverItsShaft` checks the pattern cover path (`rust.houseSmooth = 0`, Very low's `barePattern` where capitals write depth to occlude their shafts; under smooth `underLayers` blending the shaft's ghost intentionally shows through the capital's middle, `rustColumnOver.ts`), with live canaries (`houseLeft`/`columnLeft` 0 and `capital.depthWrite = false` with `houseRule = 0`).
- `villageSunStep.ts`, `villageLampHandOver.ts`, `villageHeroShadow.ts`: a frame's draws are the engine's counts
  (`FrameStats.lampFaces`, `moverFaces`, `shadowDraws`, `shadowTriangles`); a map drawn whole is told from the movers
  over a copy by its triangles, the draws alike as the idling hero is among the movers. The moon's map at midnight was
  drawn whole every frame, a lamp's face planned in the engine's frame plan (Bulwark plans it aside now:
  `commands/village.md`). Between two lamps his moon shadow read 0% at every
  pair, as the by-lamp reading's hold of the shadow's turns (`engineShadowTurns`) was missing there: a frame between
  turns read the map from before he stopped casting. One lamp's shadow of him reads 3 to 14% between four pairs on
  main and here, under the 15% the check asks.
- `villageSweep.ts`, `villageBudgets.ts`: the culled frame is read first and the whole one right after it in the same moment, and the second reads fewer materials and programs switched (a cottage's 158 and 76 against 135 and 49), as what the first frame of a moment draws (most likely the shadow maps) isn't drawn again: the budgets are the culled frame's alone. The draws are the game's camera's alone (`countedFrame`) and agree. Square facing 0 reads 235 draws at midnight against 187 at noon at High in every boot read (187 both at Very low); its cause wasn't looked into. The canary's plant (the hall culling all it may) is set again before the moment's second culled frame: letting the culls run again sets the hall's back to the doorway, and the canary's moments never stood still.
