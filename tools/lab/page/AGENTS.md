# `tools/lab/page`

- `heropick` changes to Gold only after the alternate playable spare has been prepared, then picks it. Both the first cached switch and same-hero selection must keep that colour; the fixture restores the prior preference afterward. Its canary also removes the chosen dye and must catch that loss, separately from click-through and a missing spare. Exercise unfinished-hero navigation first. If a prebooted page already warmed every alternate, the fixture explicitly holds one hero's readiness at 50% for the guard check, through `chill`/`heroWarming` and a before-frame hook, then restores the previous shares/warm flag/visibility. Report that controlled state honestly: it checks the readiness guard and hidden model, not a cold GPU compile. Never depend on machine speed to provide an unfinished hero.

- `uiPause.pauseShown` reads the pages' own cell (`.pb-pages`), which is what scrolls: the box round it never does, and read alone it called every tab unscrolled, its canary's row twice the window's height unseen on every tab. Developer mode's help on the Controls page (`.dv-help`, 240 px, dev builds and previews alone) is set aside while it measures: the lab's is a dev build, and with it every tab scrolled here where no player's does. On a phone held sideways the Performance tab with a profile listed scrolled 23 px, on main too: Send the report stands beside Profile this spot now (`ui --states pausePerformance --screen 844x390@3`).

- **A measure of what compiles turns drawing on** (`lab.drawing`, off by default: only the scene's matrices are updated) and **lets the browser go between frames while a warm-up runs** (`__labClock.realFrame()` after each `lab.step`): `lab.step` never yields, so a warm-up's tasks and link waits never ran under it, and without draws no program is ever compiled. `bosswave` read "0 programs compiled" as the Twins rose before it drew. Its late-pipeline canary needs a material with a combination of blend, side and depth settings the engine has not drawn. Three.js's `customProgramCacheKey` does not affect the engine's pipelines.
- **A canary's plant must still reach the measure as the game changes.** `village --only hallWallsSteady --canary` went unseen once the hall's walls were dimmer at midnight (its flips 0.56% of the frame by over 8 levels, 4.05% by over 2: it counts from 2 now, `WALL_JUMP`), and `cursor --canary`'s Ctrl once the game dropped a move under the lock far larger than the last (#318): the held move to Pause goes in hops (`HOP`). A canary run of `village` writes its pictures too.

- `uiPause.pauseColourChecked` checks all twelve solo colour swatches plus Any, actual 40 px touch targets, and a real Settings pick being selected/saved/worn. A touch fixture must tap: switching to mouse input changes touch sizing before its press lands. `coopPickColour` drives the live party picker, while its explicit request mode tests a competing request that became occupied in flight.

- `heropick` must choose an alternate class on the first screen as soon as its readiness allows it, before any lobby background frames. Record `Player.built` immediately around the event, before advancing frames: the old check picked the current class and missed a whole playable-body build inside the first different-hero click. Keep the unfinished-hero guard and click-through checks too.

- `uiFullScreen` also checks the `?keyboardLock=0` comparison with a lock-capable browser spy: no lock call, fullscreen remains available, and browser-owned Escape still opens pause. The lab never engages a real native keyboard hook; passing it cannot rule out a native Chrome input delay.
- `uiFullScreen` checks both manual fullscreen controls at the activating pointer event and their click. The auto listener must make no request on either control; the control makes exactly one. Keep each touch phase's request count relative to the start of that phase, because earlier manual requests are counted by the same spy.

- `manualRecording.ts` is part of `recorder`: it operates the real Start/Stop/Send controls, captures paused frames and first-frame resolution/key-delay marks, rejects outside marks, forces an upload failure and retries identical bytes, tests touch Start and sending after the automatic client quota, checks time/frame limits, and sends only to the lab's local service. Its fetch wrapper redirects every trace POST and is restored in `finally`; never let a fixture upload to production. `uiPause` shows recording review alongside all profiler results and checks the recording buttons inside the modal. The recorder's zero-tail canary must compare captured time with the required normal wait, not its own injected zero: depending on a missing boundary mark made it pass or fail incidentally after other fixtures advanced the clock.

- `behind` also changes quality while the hall is open, presses Back without choosing, and reopens it. No new head-cache misses may be sculpted on the page; background pieces retain their timing budget. Its canary finishes missing-detail jobs synchronously and must detect those misses. Worker messages use real time, so idle build polling and `hallMoves.openHall` yield real time as well as advancing the parked game clock; exhausting hundreds of simulated frames instantly can falsely report a preparation deadlock.

- `cloud` opens the save slots as the village has them (`cloudAtChronicle` in `cloud.ts`): the Save slot button is on the chronicle's card, so the hero is stood at the chronicle with its card open first. Clicked where the village hides it, `cloud` and `cloud --google` stopped at their first step.

`uiCloudIdentity` uses explicit account snapshots with the real identity renderer inside Save Slots: Google email/logo, linked methods, passkey/code distinction, legacy Google sessions and hostile email text. Its canary removes the email; service OAuth/session persistence is checked separately in `server/saves/test/google.test.mjs`.

The lab inside the game's page: TypeScript, typechecked with the game (`tsconfig.json` includes it) and imported as the game imports its modules, so there's one copy of each. `lab.ts` is the lab a measure is given (the clock, input, set-ups, pictures), `commands/` the functions the session calls by name (a module each: `commands/AGENTS.md`), and each command's measure has a module of its own (`gait.ts`, `spawns.ts`...), with the pieces measures share (`geometry.ts`, `corners.ts`, `screenCells.ts`, `flashes.ts`, `legTrace.ts`...), the pictures' looks (`looks.ts`: wireframe, faces, parts, skeleton) and the drawing buffer read back (`pixels.ts`), and `live`'s steps (`live.ts`).

The rules across the game are the [root AGENTS.md](../../../AGENTS.md), the lab's own [`tools/lab/AGENTS.md`](../AGENTS.md) (what the lab gives a measure, and what keeps it repeatable).

- **A state of `lab ui` is a module of `uiStates/`** (`uiStates/<state>.ts`, the file's name the state's), default-exporting its `Steps` (`uiKit.ts`): its `order` (steps of 10, the lobby's states before the run's, `inRun`), how it opens, checks and closes, its pictures and its canary's plants (`caught(...)`). `ui.ts` keeps what every state gets (the boxes, the cursors, the digits, the run set up) and loads each state's module as it runs (`import.meta.glob`); `node/commands/ui.mjs` reads the folder for `--states` and the run's order, and `labCode.mjs` keys `ui`'s A/B side on every module there. A new state adds its module and touches no shared list; what several states share is a module beside `ui.ts` (`uiKit.ts`, `uiLog.ts`, `uiSkillTips.ts`, `uiReadying.ts`, `uiPause.ts`...).
- **A command's module is loaded as it runs** (`commands/`): an A/B copies these modules into the other commit's tree, and one importing game code that commit hasn't got would stop every command loading there.
- **The mouse has its three buttons** (`lab.mouseDown(at, button)`, `mouseUp`, `clickWith`, `mouseTo` moving it
  held: a middle drag), sent through the DevTools protocol with the mask of those held, as a mouse sends them.
- **The page runs on the lab's clock.** Its `performance.now` stands still within a frame, and its frames run as fast as the page can; what happens in the browser's own time (a decode, a CSS animation, audio) is waited for with `__labClock.realNow` and real timeouts, and kept out of a report's lines, which must be the same on every run.
- **Check the state happened, and carry a canary** (`tools/lab/WRITING.md`).
- A measure reads what the game sends out (the frame drawn, the WebAudio nodes, the page's styles), not the game's own bookkeeping, which is what it checks.
- Pure helpers a measure uses get a unit test in `test/` (`flashes.ts`, `patches.ts`, `sweptArea.ts`, `jumps.ts` have theirs).
- `portraits` checks the real party card at the five required desktop/phone/tablet sizes: class accent, name/class alignment, host portrait star, own border, ordering and overflow. Show the HUD before measuring it (the solo lobby hides it), and yield to the browser after opening native `details`: its deferred `toggle` populates the picker after the click.
- `heropick` checks Escape/pause before any hero is chosen, with navigation blocked behind pause. It then navigates to an unfinished alternate hero, repeats its tab and presses Enter: none may save or choose him, nor show his cold model. After choosing, real W and Escape events must reach play immediately. `behind` ensures cached spares exist, disposes them before drawing (the live hero's shared lights must stay), rebuilds them, chooses a cached hero and really draws the first lobby frame: no new shader programs.

## Notes by module

What's learned about one module or folder here goes in this list, one bullet a note, led by the module's name in
backticks (`` `merchant.ts`: ... ``), in its alphabetical place, never at the end: two PRs appending at a file's
end touch the same lines and conflict (`npm run check:sorted` holds the order; the root's Workflow).

<!-- sorted -->
- `autoWave.ts`: `lab autowave` feeds Auto slow frames through the game's own frame loop (the lab's `clock.frame` at 100 ms) with the GPU's times handed to it three a frame (`noteGpuFrame`), so a window's middle is the slow GPU's whatever the engine's clock adds: with only the engine's own times, the lab's fast GPU held the target (`gpuHeld`) and Auto stepped nothing. The best frame rate is written as today's first, or Auto would read the lowest level before judging anything. It reads `autoHeld` only where the commit has it (`in`), so `--ab` runs main, which fails it as its canary does.
- `behind.ts`, `villageBuiltBehind.ts`: the browser let go every frame of the building, not only frames with no piece built: the guide's pictures, queued behind the heroes, wait a piece a frame for a boss's file to load and for the card's fence, both on the browser's own time, and stepped without a break they spun the 1200 (1500) frames away ("still building", on main too). What's left queued is named (`queuedBehind`), and the guide's slowest pieces said: the mage's picture staged, shrunk and asked to compile in one piece was 31 to 34 ms, now a frame each. `hallBuiltBehind` builds them all again once where a frame's building passed 30 ms, and fails only if that build does too: on the lent laptop held to 86% of its clock with 8 sessions at once, the hall mage's piece 84 took 78 ms once, its other pieces 23 ms at most, where here it's not among the 8 slowest (all under 10 ms): a pause landing in one piece, not its work, which is slow both times.
- `bossWave.ts`: what the game's own clock brings (a boss's rise, as the wave's first group would reach him) is waited for by the game's time (`stepUntilInGame`, 120 s of it), what the browser's brings (a warm-up's links) by the browser's: waited for by the browser's 60 s, on a shared PC and on the lent laptop with 8 sessions at once the Twins "never came" with nothing readying, and came run alone. Its error says the run as it stands (its phase, the boss's time to come, the foes come, the hero).
- `budgetSources.ts`, `budgetLines.ts`: `cast`'s canary for the budget's breakdown is a white ball (`lab canary:
  glare`) stood in the camera's sight at the middle of a sixteenth, in a run of its own: at the skill's aim 8 m ahead
  it stood inside the crypt's wall, 3 m ahead of him his body hid it over the shoulder, at the screen's middle four
  sixteenths met and it lit a quarter of each, and under the strobe its light was given the strobe's change (the
  flashes' canary missed). Broken (no thing taken out), the breakdown names nothing and the canary fails.
- `cast.ts`, `flashSources.ts`: a flash's change is shared out among the scene's things with its start read at its
  end's exposure too (`TUNE.exposure`), so a change of the exposure alone is left to the rest: read each at its own, the
  canary's strobe scaled every thing's light and was given to the sun's light (0.091 of 0.126). It names Steel Tempest
  through the eyes in the forest, 3 flashes a second at the screen's foot, not looked into.
- `compiles.ts`, `programs.ts`: a pipeline first asked for is counted off the engine's census (`PIPELINES_ASKED`), named
  by its descriptor (`what`). Under the engine three's programs are none, and three's `renderBufferDirect` watcher threw
  at its first draw; a canary of a three material of its own (sheen, iridescence) makes no pipeline of its own there,
  the engine's pipelines being set apart by blending, side and depth writing (`describe` in `engine/materials.ts`), so the
  canaries draw a blending none else has.
- `coopPlant.ts`, `friends.ts`, `uiCoopRoom.ts`: a canary's fault in Play together is planted in the dialog's
  sheet (`plantInCoop`), stepped three frames and taken out after: the page's styles they planted reached nothing the
  engine draws, and `friends --canary`'s textOverlap, columns and layoutShift and the room's narrowed column went
  unseen. A tree that draws the dialog on the page (an A/B's older side) plants the page's styles still. `friends`
  reads the tabs and the code's line after three frames (`laidOut`): read at once, they "moved" as they were laid out.
- `crownShade.ts`, `groundShade.ts`: `lab light --shade` weighs each shown kind of tree's simple crown's shadow (its
  skirts, `Geometry.userData.caster`) against its grown leaves' on level ground, from the two shapes alone: no frame
  is read, so it says the same at any level and costs a second. The shapes are the kind's in its own space
  (`shapesOf` in src/world/simpleTrees.ts makes the simple one at any level), the sun the strongest shown light that
  shines one way, as the engine takes it, turned four ways round the tree: under one turn alone the young trees
  read 1.16, under another 1.47, so a kind is judged over the four together and its turns said beside. A shadow is
  drawn onto the grid, a triangle's as a triangle and a leaf disc's as an ellipse, a cell counted by its middle
  (`groundShade.ts`, unit tested): the first read, a `lab eval` that marked every cell a sample point fell in, counted
  a card edge on to the sun as a line of cells. A place with no sun or no crown that casts from a shape of its own
  is a problem (nothing read), and the command refuses `--shade` where no scenario stands among trees.
- `death.ts`: a body whose hips fly over `FLEW_MOST` (6 m) over the floor is a problem, its canary one thrown straight up at 40 m/s (from play: "when killing the big lava guy in crypt with mage skills, he will sometimes launch into stratosphere"; `--foe brute` stands the Cinder Brute). Not reproduced: every mage skill's kills of brutes, a hair from death and with little to spare, rose 2.4 m at most on main and on the branch; so did their combos (`--combo 3,1`, `2,3`, `1,2,3`, `3,2,1`, `deathCombo.ts`: the foes holding 30, 60 and 90% of what the whole combo deals, so they fall early, midway and late in it), dazed and `--awake` (up and fighting as they're killed, mid-slam and mid-throw). A brute's slam never struck itself (`FX.slam` skips its own id); it struck the brutes beside it, which spare their kind now (`EnemyDef.sparesItsKind`). `--awake 3,1` at 60% found two of the ragdoll's own faults, on main too: a storm-whirled brute's head put through a post to its far side (its upper trunk lay inside out after, the arms drawn 30 cm off their shoulders), and a hand held back off the dais's riser that sank 25 cm through the floor below it (`src/entities/AGENTS.md`'s `ragdoll.ts`); with them gone, main's Starfall chest 6 cm under the floor went too. Its runs aren't the same twice (a stretch read 9% in one run and under 8% in the next): judge a change to it by two runs or more. The turned-back canary turns its body 40 times its own blow's twist back (`CANARY_TWIST`, as hard as `MOST_TURN` lets a body turn): at three times, the brute, heavier for its size, turned 4° against it, under `TURN_WRONG`, and went uncaught. A combo's `--trace` lists its passes' bodies as a single skill's does. A ragdoll lifted clear of the floor as it went limp (all its points by the deepest one's depth) changed nothing there but Glacial Nova's frozen falls (flown 1.3 m where they stood), and was taken out.
- `death.ts`: the hero never lands a critical hit while a pass is measured (`onePass`): the second pass leaves each foe 0.8 of the first's damage short of death, and a crit left it standing, so which bodies fell changed from run to run.
- `digits.ts`: the old style's canary takes the lining faces away and puts them back as it ends (`plantOldStyle`):
  deleted for good, every state after it in a run read its digits old style, the choice's chips among them.
- `draws.ts`: the ghosts' count is a pass of its own (`ghosts`, its camera the scene's on `GHOST_COUNT_LAYER`): counted as the scene's, its 40 to 50 draws read as the scene's own. Its last list names the programs and looks drawn by more than one material (each a draw of its own however alike): what's left to merge, found by it (the village's ghost was 46 draws drawn mesh by mesh).
- `folkPortraitsSeen.ts`: `lab talk` pictures the folk's portraits side by side as their cards show them and
  holds each one's saturation and blown share to the others' (its canary burns Bertram's). Bertram's was 25% blown
  (Hollis's 6.8%) as the engine lit every scene drawn apart by the shown place's point lights, the lamps and the light
  cache too, and his portrait is staged where he stands in the tavern, among its hearth's and candles' light: at no
  portrait light at all he still read 14% blown. A scene apart is lit by its own lights alone now
  (`Bridge.lightsNow`, `LightCache.dark`): 1.3%, Hollis's 0.4%.
- `gpuPasses.ts`: the frame by its parts is the engine's breakdown (`gpuParts`), the canary the bloom taken out: its
  passes keep a fifth of their time with `TUNE.bloom` 0 (0.17 ms of 0.78 at 2880 by 1800 at 2), so it asks them to
  halve, not to go.
- `gpuTurns.ts`: a change's GPU time is the engine's clock's (`gpuClock`, Bulwark's timestamps): it timed three's renders by WebGL's timer queries, and `scenecost`, `glowcost`, `fire --cost`, `envcost` and `perf --parts` stopped at their first timed render under the engine. The clock takes one frame at a time and leaves untimed a frame drawn while one's time is on its way, so each frame is drawn in a browser frame of its own and waited for, the frame drawn untimed meanwhile so the GPU never idles (the profiler's way, `engineTiming`), and a canary's frame drawn twice is timed render by render and added (`times`). Each side is drawn whole before its turns (`drawnWhole`: no pipeline still compiling aside, whose draws are left out). Read it with the GPU loaded (`--screen 2880x1800@2`): at 1920 by 1080 on Low the 4070 Ti's frame is 0.35 ms, its clock wanders, and the drawn-twice canary read 1.34 times once (1.99 loaded). `scenecost`'s parts are the engine's own (`frameParts`, the profile's), and its `--frame` MSAA says what the engine draws: WebGPU has 1 or 4 samples, so High's 2 are drawn as one and no level asks for 4. `glowcost` dropped its third way (the glow's code taken out of three's programs: the engine's kit shader is one), and found the engine's shared kit materials never sent the glow's numbers past the 32 that tell them apart (its clock, shape and strength: `sendTail` in src/engine/materials.ts), so the glow stood still and Settings' Gear glow off left it drawn.
- `grassCount.ts`: the engine has one read of its blade counts in flight at a time, asked for as it draws a frame and taken in as it draws one after the read has come, which needs the browser let go: none comes while the lab steps frames without letting it go. So the first counts after a check's settle were asked for in its first frames, before the view had settled, or in the view before (over the shoulder the last view's count held seven frames, and three readings alike passed as steady). `drainReads` draws three frames, each waited for on the GPU and the browser let go, before counting; a count stands only if a frame drawn since the reading began listed as many blades (the list sways a little with the view). It was the flake `grassOnLow` hit in the suite's shard 2: High 526434 vertices over the shoulder against 635304 back, and 84582 from above against 76494.
- `guideOpen.ts`: a page's own picture is timed from its opening less the card's time on the pictures' draws (`onCard`: from each draw sent to its fence, `portraitTimes`' `sent` and `onCard`), as the browser's compile is left out: a program's first draw is where ANGLE compiles it, and the Twins' draws, sent before their pages opened, were done on the card 200 to 350 ms after, or waited for the picture before theirs (one is drawn at a time); a late picture's pieces say when each began. The browser is let go after each click (`realWait(0)`): `lab.step` never yields, so the click, the spinners' styles and the frame after it were one long task, the mage's page 150 to 195 ms, on main too, where alone it made none.
- `guideOpen.ts`: of the pipelines asked for while the guide is open, those first asked for in play alone are judged (the loading screens done with and no warm-up behind the lobby on, as the game counts them late), and each is named with the game's functions that asked (`watchAskers`, the stack read 80 frames deep: the engine's own fill the default ten). Counted whole, `lab guide` failed in most runs on six lit pipelines at 1 sample, cull none, which the engine's walk ahead asked for (`Ahead.prepareMesh`): the rooms' layers, asked behind the lobby ahead of their need. Ruled out first: the guide's own draws, and the first late walk's `ROOMS` ask (waiting for it before G still read six).
- `guideRapid.ts`: the foes clicked one a frame without waiting, as a player clicks through them, then the last page's
  frames and its picture timed (`rapidClicks`, `rapidProblems`: any frame over 6.94 ms, or the picture past 500 ms).
  `guideWalk.ts` runs it with the pictures made and forgotten (`forgetPortraits`).
- `guideWalk.ts`: `--tune` is set on the page before the walk (`commands/guideWalk.ts`): the command took it among the set-up's options and never passed it on, and `--tune guideMorph.on=0` measured the same code both ways till a run said what each click changed. A command that takes `SETUP_OPTIONS` without a set-up of its own passes `tune` itself, as `feet` does. On this shared PC the walk's count of pages over budget moved 19 to 25 for the same code: compare on the lent laptop, exclusive, a round of each side or two.
- `hallNear.ts`: the lab's boot gives every warm-up up behind the lobby by its own gaps between frames
  (`WARM_BEHIND.givenUp` holds the fight, the heroes and the rooms as a command begins), so `hallnear` clears it
  and sets `heldMost` itself (0 held, none not held) before walking him up: read as the boot left it, the heroes'
  warm-up never began near the hall in any run. Its run is left for the village first (`toLobby`): the set-up's
  run kept him out of it. Under the engine a return's boot asks for the heroes as it ends (`main.ts`), so
  they're warm before he nears the hall, `--cold` or not: it says there's nothing to measure (it failed asking for
  `--cold`).
- `haze.ts`: the weapons are the named ones a blow is measured by and whatever else a hand holds (`isHeld`: the staff, the bow): by name alone the mage's and the ranger's runs said "no weapons in the frame" with the staff filling a third of it.
- `houses.ts`, `housesFaces.ts`: `lab houses` hung on main, unseen, its page held in one task: the faces round a door are read by some 80 thousand rays, sent at each of the room's meshes whole, and the rooms' still parts had become merged meshes of thousands of triangles (`mergeRoom`). They go at chunks now (`rayChunks.ts`), and only those that reach the front wall, where every ray starts (`reachesFront`): 6.5 s a room, the check 61 s. While it couldn't run three more of its readings went stale, found by its canary once it ran: the chandeliers against the beams read each one's meshes, of which a merge leaves none, so it passed with nothing read (it reads `mergedParts` now, the box of each mesh a merge took, kept by `mergeStill` in dev builds, and throws where a chandelier or a ceiling has no part); the programs compiled going in were three's, none under the engine (it counts the engine's pipelines made, `PIPELINES.made`, 0 in every visit; the plant that compiled one is gone); and it found a real fault, the shop's crates' posts in their lids' top face. A check that sends thousands of rays at a place sends them at chunks, and a command's work on its page has a limit now (`COMMAND_TIMEOUT_MS` in `node/side.mjs`, 20 minutes), so one held so fails saying it.
- `kit.ts`: `lab kit` builds the kit's pieces in the lobby, each in a colour nothing else has (magenta), and reads
  them off the engine's frame: a wrapped text's lines by its height and none of its ink past its block, a scrolling
  panel turned by the wheel to its end and none of its rows drawn outside it, a field clicked and typed into. The
  wrap's canary went unseen once, its line count exempted from the canary's run: left unwrapped, a line is squeezed
  into its panel's width, never spilt past it, so only the count catches it. The field's words stood centred at its
  top till it was checked where they stand (a field in a column took the column's centring). A dashed border's top
  edge is read lit about half its length. Words spilt past the wrap's block are looked for in the gap beside it alone:
  read to the screen's edge, the minimap's purple marks in its rows counted as 45 pixels spilt.
- `lab.ts`: the engine's own checks of its frame after the load are held (`holdFrameChecks` in `src/engine/said.ts`): each reads the frame back from the GPU, and on a page booted for a command they fell in its first measure, a frame of 33 ms on the lent 4080 laptop where its frames took 2 to 6, and `heroesStandInPieces` failed alone and on main. `lab rustcheck` checks frames itself.
- `lab.ts`: `drawn`'s lit pictures (`lab.drawn`, the close-ups `glow` and others read) are read off the engine's canvas in the task that drew them (`shownIn`, `readOpaque`): they were cropped from three's canvas, blank under the engine, and `lab glow` read no glow on any item, every reading of it passing over nothing. A measure that reads pixels names the canvas it reads (`drawnCanvas` in `pixels.ts`), never `G.renderer.domElement` (three's canvas then; the engine's now, three's renderer gone, #973). An element the kit draws in its place (`.kit-mirror`, hidden off
  the page) is read and pressed where the engine draws it (`boxOf`, `middleOf`: `drawnAt` in `ui/kit/press.ts`):
  read off the page, the choice's buttons were 1 px boxes in the window's corner.
- `lab.ts`: a key held through a picture is put in `lab.keysHeld` (the game's name, `altleft`): every frame then holds it, `screen`'s own too, which hold no keys otherwise. `cursor --parts world` pictured the Alt cursor with Alt let go, the cursor hidden, and held again it came back at the crosshair, so its click landed in the screen's middle.
- `levelDrawn.ts`, `lightReached.ts`: a quality level set in play isn't drawn at once. The engine draws on with the
  making of the level before (its lit shaders, and the scene graded from a frame of light or drawn straight onto the
  screen) until the new one's pipelines have compiled aside, some 50 of them, on the browser's own time
  (`src/engine/plainSet.ts`), and `lab.step` never lets the browser go: a measure that sets a level and reads a frame
  a few steps on reads the level before's making. `light` did, and read Very low's canopy by which level stood before
  and how many views had gone by (the forest through the eyes at 90°, the top third: 0.078 of white after High or
  Low, 0.055 booted in it; 0.055 each way waited for, 0.062 since #1131), which passed for a state the game leaves
  behind. `light`'s `settle` waits for the compiles by `drawnWhole` too since #1131, which lets the switch come. A
  measure that sets a level awaits `levelDrawn` before it reads: the frame drawn again and the browser let go until
  the engine has switched (`rustSwitching`), the game not stepped meanwhile, so its clock stands where every run has
  it. `light --reached` holds a level to itself however it was reached; its canary is the level read early. Still
  setting a level and reading on without it: `sceneCost.ts`, `gpuPasses.ts`, `profile.ts`, `perf.ts`, `glowCost.ts`,
  `itemGlow.ts`, `fire.ts`, `pottery.ts`, `villageGrassLow.ts`, `villageLampsLow.ts`, `villageSweep.ts`
  (`villageBloomLow.ts` and `rustPlain.ts` wait by their own).
- `levelSwitch.ts`: `lab levelswitch` boots at a level and Resolution and switches in play from stop to stop, counting each frame's draws left out for a pipeline still compiling (`PIPELINES.unready`) until it draws whole. Only a making's first switch is cold (each making's pipelines are kept after), so every pair of makings needs a boot of its own: High's and Medium's (the whole lit shaders, graded), Low's and Very low's below 100% (the plain ones, graded) and Very low's at 100% (straight onto the screen). Booted at the lab's 100%, Very low had made the last already and the owner's switch from 25% read clean: boot as the player did (`--boot-resolution 0.25`). Every level draws 1 sample a pixel (WebGPU has no 2), so the samples never change with a level. `--biome forest` switches in a run with its first wave's foes up: each making's first switch asks for 50 to 60 pipelines in play (Medium to Low 58 to 60, Low to Very low 50, Very low to Low 50), High and Medium none between them.
- `lobbyStart.ts`, `lobbyFrames.ts`: `lab lobbystart` lets the page's time pass between the frames it steps (`LabClock.flow`) and puts the browser's clock in `perfClock`'s place: the game times the slices it spreads over frames by them (`builtInSlices`, `tickDetail`, a warm-up's compile), and on the lab's clock, standing still, none ever ended, so a hero's whole build, 11 poses of a hall hero and every hero's simplified triangles each read as one task of 60 to 350 ms that a player's browser spreads over frames. What held the page between frames is the message round trips that ran a task (`untilResumed`), not the time a slice waited for a worker. Its ceiling is 25 ms (two warm-up tasks of up to 10 ms can run between two frames); the aim is 12. The heroes' fewer triangles are made in the game's worker under it (`detailOnPage(false)`), and on the page everywhere else in the lab, by the fixed clock (`detailOnPage` in `lab.ts` calls the game's where the tree has it: an A/B copies the lab's page code into main's tree, and a named import of an export main hasn't got stopped the page loading there). `--held` sets `WARM_BEHIND.heldMost` to 0, as a phone's GPU holds the frames behind which the lab's never does.
- `looks.ts`, `haze.ts`: a look (wire, faces, parts) is drawn by the engine (`drawnByEngine`), its pipelines made
  first on the browser's time (`readyLook`, which a command awaits before picturing in it; a draw left out throws).
  Three drew it on a canvas of its own and the engine's, last drawn as the player sees it, was read: `sheet --look
  parts` found none of the hero in any view and passed, and `haze` read no weapon surface. The engine grades every
  pixel, a flat colour too, so a part is found by its colour as shown, read off a palette of every part's colour laid
  just past the camera's near plane and drawn with each picture (`shownPartColours`): matched to the colours given,
  only the first part was found. A look puts the meshes in materials of its own and back, and the engine makes their
  pipelines again: the frames drawn next leave them out (`haze`'s weapons, shown and hidden alike, read 0%), so a
  measure that reads the scene after a look draws it whole first (`drawnWhole`). The engine draws no wireframe (the
  `wire` look draws the parts filled) and nothing with its colour write off, so the world doesn't hide the
  hero in a look. `haze --class warrior` reads the axe hazing 0.9% of the frame at 270 degrees in the forest, on main
  too, where its missing surface had every case fail on a halo instead: not looked into.
- `memoryWaves.ts`: memory is read after a garbage collection the browser makes (`Lab.memory`, the DevTools
  protocol's `HeapProfiler.collectGarbage`: the page has no `gc`), and its heap is the JavaScript heap alone: a typed
  array's bytes are outside it, so a canary of a 2 MB `Uint8Array` a wave went unseen (it leaks plain objects). What a
  leak keeps is named by `--snapshots`' way from the root to a sample of each kind: grouped by the first holder alone,
  a node's holders are its own children's `parent` edges and named nothing (`node/fightHeap.mjs`, `stepsFromRoot`).
- `music.ts`: the village's lobby plays the hour's battleground's track (`biomeOfHour`): each round holds the hour to its battleground's (`HOUR_OF`), and the lab's own hour had the forest's lobby play the crypt's.
- `odoHands.ts`, `odoLedger.ts`: a hand's skin is posed as it's drawn, by dual quaternions (`dualSkinned`, `dqsBlend`'s
  sum): a `Vec4` sum must start at `(0, 0, 0, 0)`, as its constructor's w is 1, and with the dual part's w off by one
  every point read 1.6 m off its hand. Each point is checked to lie on its hand (`SKIN_REACH`), which caught it; with it
  read so, nothing reached the ledger and the read passed. A point is judged by its least way out of the ledger's
  solids (`ledgerDepth`), not straight down: a fingertip squaring the book's fore-edge, a millimetre inside it, read
  10 mm into the pages.
- `odoPosture.ts`: his eyes are read on the jar he reaches for alone: the one his left hand is sent to, his hand empty
  and still where it stood on the crate. Read on any jar near his wrist, the one left on the crate as he carried
  another past it read his look 112 degrees off, and the look was found 20 degrees short only once that was gone.
- `odoTouch.ts`: a solid's deepest point is always near its middle once a hand passes through it, so a read of "0.1 cm
  off its axis" is a hand through the jar, not a point misread: say which thing (a jar's number, held or not, how far
  off its hold), where each hand is sent and the frame's task. Read so, the jar's faults were four different ones in
  turn (the shelf's nudge, a jar beside the one taken, the jar's turn swapped as it was taken, the reach a few
  centimetres short), each found by its line.
- `outlineShape.ts`, `outlines.ts`: `lab outlines` holds every kind of outline the game draws (the hall's hero, the
  hero in the village, a foe, a seat by the campfire) to the thing's silhouette, read from frames drawn at one moment
  with no outline, the thing shown and hidden: read with the outline drawn, its glow round the line went as the thing
  did and was taken for it, and every outline read 100% inside on three's commit too. Deep inside is the silhouette
  all round a line pixel within 5 px: by rays meeting the thing within 14, the gaps between his legs and his arm and
  body, which the line rightly fills, read 10% of his outline. The engine's outline is taken away through its own
  call where the commit has it (`import.meta.glob`), and a frame left with magenta in it throws. Its canaries: his
  head alone outlined (13% inside), and his outline read against his head alone (92% far): his neighbour on the dais
  outlined with him went unseen, off the screen.
- `pagePaints.ts`: every state of `lab ui` says what the page still paints itself (`page paints: N (...)`), each
  outermost element shown that paints words, a fill, a border, a shadow or a picture outside the kit's
  `.kit-mirror` and `.kit-ghost`: what is left to move onto the engine (#973), main's new UI among it.
- `perf.ts`, `uploads.ts`: each phase says what a frame sent the GPU: the engine's device's queue's writes
  (`writeBuffer`, `writeTexture`, `copyExternalImageToTexture`: their calls and bytes, the queue's prototype wrapped as
  the first count is asked), and the scene's buffers whose version changed, by object and attribute (each handed to the
  engine again): on a phone's GPU a buffer written while a frame queued still reads it holds the page. They were the
  WebGL context's calls, none under the engine: empty. The village at High sends some 375 to 470 KB of buffers a frame
  in 50 to 60 calls (the particles' pools the most) and a 208 KB texture every other frame. Its draws and triangles
  are the engine's (the scene's and the sun's map's), and what it calls compiled as it was timed is named: the
  village's walk at High asked for two lit pipelines at 1 sample, culling back faces, not looked into.
- `perf.ts`, `programSwitches.ts`, `matrixWalks.ts`: each phase counts the programs switched and the objects walked as well as the draws (`gl.useProgram` and three's `updateMatrixWorld` wrapped as the page loads; no switches on WebGPU): a switch sets again every uniform a program reads that its material's don't, and the walk went down every hidden part too. Exact counts, where the page's ms moved by a millisecond or two with the shared PC's load: compare those first, then time on the lent 4080 (`--exclusive`).
- `perfParts.ts`: the ways of drawing timed in turns are the engine's switches (`TUNE.depthFirst`, `nearFirst`,
  `shadows`, `shadowTurns`): three's draw order, a depth pass of three's own and three's shadow map's `autoUpdate`
  reached nothing the engine draws (it reads no `renderOrder`). What the switches ask for themselves (15 pipelines:
  the depth in one pass) is said apart from what play compiled late, which `perf` failed on. Its canary is caught
  with the GPU loaded (`--screen 2880x1800@2`) and missed at 2 Mpx, as its entry says.
- `pickGrid.ts`, `inFrame.ts`: the picked meshes are drawn by the engine (`drawRust`, flat unlit, a channel a group,
  on a layer of their own over black) and read off its canvas in the task that drew it, drawn again on the browser's
  time while their pipelines compile: three's render target and `readRenderTargetPixels` had nothing to draw into,
  and `framed` (the eyes' notes of `sheet`, `live`, `fitrest`) threw at its first frame. `framed` is async now.
- `pipelines.ts`, `pipelinesHeld.ts`, `askers.ts`: a pipeline first asked for in the boot's last step and drawn in the lobby is a problem only where a frame under the loading screen set it still compiling (`PipelineAsked.heldTheBoot`, set by the passes' `setPipeline` while `PIPELINES.booting`): judged by when it was asked alone, it failed on 11 none of which the boot waited for, 10 of them asked behind the lobby once it showed (the walk's rooms' layers) and one by the other heroes' warm-up beside the last step (`want('heroes')` in `main.ts`). Each is named by the game's functions that asked (`askerOf`, off the stack a dev build keeps on the census, `PipelineAsked.stack`: the engine asks inside its own draw and its warm-ups after an `await`, where three frames named nothing; six do), and the engine's own note of a pipeline met first in a frame's draw names its meshes (`askedInDraw`). On a cold boot here no pipeline held the boot's frames (0 of 64), so `--canary` plays the boot over in the lobby with every pipeline held back and a box of a blending of its own drawn: its pipeline must read as held.
- `practice.ts`: a second cast is a fault only if it fires within the first's cooldown (`COOLDOWN_SLACK`), and the
  line says when each fired and the cooldown it found: the key is held through a drawn shot's draw, and a key held on
  past a cooldown's end casts as it ends, as the game means it to. Counted as "cast again at once" whenever it fired,
  the ranger's Briarflight (3 s, a 2 s hold and 0.95 s after) failed every case, on main too, its second shot 4.4 s
  after the first (#1042).
- `profileLadder.ts`: `lab profile`'s checks of the profile's ladder (`src/perf/shownLadder.ts`): every rung timed over its 40 frames with a GPU time, the rung that sends nothing shown after 1 of the display's frames, none lost, the canvas and the scene left the size they were, no way that draws the frame as it is making a pipeline (each way's asks are noted and named: the quarter canvas made 8 of the other making's till the engine sized both in one call), and each rung drawn again reading the GPU's clock between two of its drawings. Two canaries, ways of their own left out of the report's lines (`asPlayed`): 30 ms of the page's work a frame which no GPU clock sees must be shown after more of the display's frames and read as work outside the clock; drawn twice with 20 ms of the page's work between the two, the GPU's clock must stand still that long less its own time (19.1 ms read for 22.1 less 2.9) and be told as the page's wait, never the GPU's work. Run it with the GPU loaded (`--screen 2880x1800@2`): at `--device phone` on Medium this PC's GPU ran out of memory, 170 ms a frame, and every check of the profile failed.
- `programCompiles.ts`: the compiles are keyed as the browser keys them, a stage's module, entry point and
  constants: the census by fields (`programs.ts`) counted 102 pipelines where 33 fragment stages were compiled and
  the rest came back from those in a millisecond or two, so a count of pipelines said nothing of what a boot pays.
  Modules are told apart by their labels (Bulwark names each shader's by its id, a joined one's apart), named by the
  game's shader (`Bridge.shaderNames`). Its canary is a look whose shader no list names, so a module of its own.
- `programCost.ts`: a time is the browser's clock's (`__labClock.realNow`): by the page's `performance.now`, the lab's,
  every compile read 0 ms. Salted by a comment at the code's end, the 80 pipelines took 21.5 s here; the same salt
  again came back in 1 ms of 519, the browser's caches keying a shader by its code. Salted alone, every pipeline
  pays its module's whole compile, which the game pays once a module: `costsShared` salts a module once for all its
  pipelines, the reading of what a boot pays (13.6 s where alone read 25.7).
- `questCard.ts`, `changedPixels.ts`: the hunt's card is read off the engine's frame, the pixels it changes shown against hidden, less what the world changes there between two frames without it (the grass, the fountain, the light adapting after a run: 11 thousand of a 36 thousand box): read off the page (`#quest`'s words and classes), `quest` passed while the page's card stood out of sight and no player saw it. Counted as its gold words alone, a phone's card over the library's lit gold wall read fewer gold pixels than the wall alone. Its canary hides the drawn card for the shown read, in the library and out of doors.
- `questCardLayout.ts`: the quest panel's parts each inside it, it inside the window, and a line's words inside its own box (`Panel.wordsWide` against its drawn width: a line wider than its box is squeezed, never spilt, so its box alone reads nothing wrong); its arrow clicked folds it (under 0.7 of its open height, its count gone, the cookie `1`) and tapped opens it (`0`), the mouse moved after so the hunt goes on out of touch mode; its open size the same at 0 and 1 of 10. Its canaries: the title on one line and longer (`QUEST_CARD.titleOneLine`), the arrow doing nothing (`QUEST_FOLD.dead`). `quest --card` stops after the first page, about 40 s a screen.
- `rustFlames.ts`, `rustStill.ts`: a check of the doorways' cull or the flames stands him in the hall turned to its
  door (`inHallLookingOut`, `lab village`'s stand): before its dais, his back to the door, the camera looks out of no
  doorway and into none, and from above no flame is in view, so both read nothing whatever the switch (405,428
  triangles either way; no flame at fewer pixels). The cull is read by the frame's triangles: the engine batches
  alike things as one instanced draw, which a hidden one leaves with an instance fewer.
- `rustLook.ts`: photo mode's look is read at saturation 0 and 2, each 8 px block's colour apart from the frame's
  mean tint, over the screen's middle: the engine draws the HUD's panels on its canvas, the grain is coloured pixel
  by pixel, and the grade tints shadows cool and highlights warm after the look, so on the village's square
  saturation 0 kept 0.36 of the colour with the look plainly grey on screen.
- `screenCells.ts`, `trail.ts`, `fire.ts`: a frame is read off the engine's canvas in the task that drew it (`webGpuPixels`) and summed on the CPU. The sums were made on the GPU by a WebGL program of the lab's own (`gridSums.ts`, gone), and `cast`, `fire` and `trail` stopped at their first frame under the engine ("gl.readPixels is not a function"). What still meant three under the engine, and what reads the engine now: a wait for the GPU is the engine's device's queue (`gpuDone` in `core/webgpu.ts`, `engineWorkDone`: three's queue alone never waited for the engine's frame), the exposure a canary strobes is the engine's (`TUNE.exposure`: three's `toneMappingExposure` reached nothing, and `cast`'s strobe went unseen), a count of what compiled is the engine's pipelines (`PIPELINES.made`: three's `info.programs` is undefined on its WebGPU renderer, and sixteen checks read 0 whatever compiled), and a particle pool hidden by `visible` is hidden from the engine too (`engine/sprites.ts`). **The engine's first frame after the camera is aimed isn't its steady one**: `fire`'s fire put out read lit by the fire's bed (77 pixels 0.09 of white apart from the next frame), so a reading taken right after a camera cut draws a frame first and lets it go.
- `shaderModules.ts`: `naga` reads the modules off the lab's page script's list (`__labShaderModules`), not the
  engine's census (`PIPELINES_ASKED`): the census holds the scene's pipelines alone, and a module never drawn with yet
  (an effect's, the post chain's) is still one Firefox must take. Modules of one code are checked once.
- `shadows.ts`: the hero's shadow from fewer triangles (the engine's `casterGeometry`, held whole by
  `holdShadowsWhole`) against every triangle, the pieces counted by the engine's `casters`, and his shadow taken away
  in every case: it compared his pieces cast as one (`castAsOne.ts`, since taken out) in three's shadow pass, which
  the engine never ran. Through the eyes he looks down at the ground away from the sun (`lookAtHisShadow`): level, his shadow falls
  below the view, and a check there read nothing whatever was cast (#869 failed every case through the eyes on it).
  His hidden body must cast there too (`castsUnseen`, #893: from #270 it cast nothing by design, his arms' shadow
  alone); its canary leaves it uncast. Close up, fewer triangles differ in up to 3.5% of his shadow's pixels, held
  to a share of it there (`COARSE_SHARE_EYES`).
- `shimmer.ts`, `thinPixels.ts`: a part is read by the frame drawn with it against the frame drawn without it,
  and **the engine shows a mesh's `visible` a frame late**: hidden and drawn at once, a part is still drawn, and
  every part read the light of the part before it. Each read draws a frame first and reads the one after
  (`settledFrame`, the first draw a pixel's box so it costs nothing). The square's curbs were kept out of what it
  hides, taken for never drawn again once hidden and shown: read so, they come back like every other part
  (`village --only curbsShownAgain`, 20 hides and shows at one moment). A slit is a dip in how far the two frames
  differ, never coverage: depth of field blurs what is near, and a board 4 m ahead read nothing as covered or not. A part is judged by its worst square of the screen
  (`TILE`): whole, the palisade's few popping slits among its steady edges flickered 0.04. The canary is a comb
  of slits as wide as the walk: one slit crossed a square in a few frames and no square read it. A thin pixel counts
  only on a line of them (`runsOn`): an edge's stair and a notch's point, which every silhouette has, read the
  palisade's tips as much as its slits once those were backed.
- `shop.ts`: a hung thing is read by rays against the room as drawn (`RoomRays`: its meshes cut into chunks, not
  what the shadow map alone draws): from each of its points nearest the wall, the wall's face behind it (the first of
  the shell's materials, `userData.shell`, a ray from the room meets: the wainscot's rail stands 7 cm proud of the
  plaster, and a shield read against the plaster's plane passed while its foot stood behind the rail) and what's
  behind it toward the wall. A resting thing is read down from points along its undersides onto what holds it (by
  its material), each ray started 2 mm up inside it and a fraction of a millimetre aside: started on the point, a
  touch at no distance was left out, and a ray through a corner two triangles share missed both (a pile's scrolls
  touch corner to corner). Points from its corners alone missed a scroll lying along a shorter one (a cylinder's
  corners are at its ends), and its lowest points by the floor's cells lost a strap's top on its peg to its runs.
  The canary moves the records' points (off the wall further than a thing is thick: they're cast from through it).
- `sparkle.ts`: a highlight is read as what a frame drawn as it is has over the same frame with the glossy materials
  made rough (their `roughness` set and put back, no pipeline made), the eye's adaptation held for both: summed as
  the brightest pixels in each bottle's box, the first readings were a candle's flame near the camera and the HUD's
  "Trade gear" prompt, which the engine draws on its canvas. The clock stands still and the camera alone moves, so
  nothing but the view changes from a frame to the next. The canary's speck is drawn in the first draw alone: a
  glowing thing drawn in both cancels out; it's a thing of its own floating before the walk's middle, as planted on a
  bottle a shelf or the bottle's own box drifting off it in a strafe hid it. Its things are found in
  `sparkleThings.ts`: a glossy material's merged meshes cut back into their things by their vertices and their
  triangles (by vertices alone the fountain's water, 300 over two metres, was 104 scraps and never read). Its places
  and walks are `sparklePlaces.ts`.
- `studio.ts`, `looks.ts`: the studio draws by the engine (`drawRust` with a scene and a camera of its own), its
  tile read off the engine's canvas in the task that drew it; three's `readPixels` it used before has no drawing
  buffer under the engine, and `hood`, `hands`, `weapons`, `turnaround`, `neck`, `herolooks` and `maps --pictures`
  stopped at their first picture. A picture is drawn again on the browser's time until no draw is left out for a
  pipeline still compiling (the studio's lights ask for 11 of their own), with a plain grade (no vignette, no bloom)
  and the game's particles held out (the engine draws their pools with any scene: the lobby's motes were dots on the
  backdrop). The backdrop is read as the engine draws it, its mean over an empty studio and its grain's reach as the
  slack. The `faces` look is a front material and a back-faces twin of each mesh: chosen by `gl_FrontFacing` in a
  patch of three's shader, every face drew alike, and the fist read as seen through from every side.
- `tavern.ts`: read the engine's `PIPELINES.made` before room entry and sample draws while still inside.
  Calling the draw sampler after the carry left the room measured the village. The first-person 10% beat
  comes before confirming Drink because the choice holds the cast at 16%. On touch, position the mug clear of
  the movement pad and put it down from an open edge within reach of the bar.
- `tavernTouch.ts`, `keeperBoostRun.ts`: the touch part leaves the game in touch mode, where E takes no mug (no
  pointer to aim it), so the boost part moves the mouse first: it passed only while a stray talk's Escape, a fault of
  the drawn buttons' (Put down's tap opening Bertram's talk), happened to end it. The choice is pictured
  (`ale-choice-touch`).
- `textOnScreen.ts`: text the kit draws is read as its lines' boxes as drawn (`drawnTextBoxes`: a line its nearest
  element that isn't inline, its runs named together), and only a line with a panel of its own (`kitDrawsItself`): a
  line not drawn yet read the dialog's box round it, and every two texts in a fresh card overlapped by 1219x487 px.
- `throws.ts`: the vine's shot lets the bow go `SHOT.loosedAfter` frames into the hold, drawn as far as it is: held for its whole draw and the quiver's fetch from the throw, the arrow left a frame after the vine let him go (on main too). Its dash canary is planted on `Player.prototype`: on the hero the command began with, it went unseen once each case's set-up built him afresh (#852), on main too.
- `tooltips.ts`, `hits.ts`: what is set on the hero before a cast is set on the hero the cast's own set-up builds (`castAt`'s `prepare`): a set-up builds him afresh (#852), and the modifiers set before `castAt` were gone by the cast, so every hit was dealt at his own stats under figures read with the modifiers, and every class failed (the ranger's crit "35%, the hero's 8%"). A given skill's figure is read on that hero too, before the canary's raise: read on the one before, the last cast's raise was in the figure already and the raised Health went unseen (the warrior's ward alone caught it). A wall is read as it rises (`watchingWalls`; a plant is asked again only until it says it's planted), and Hedgeward is cast with its foes beyond its reach (`CLEAR_OF` in `hits.ts`, out of `death`'s `STANDS`, which `death` casts): stood 2 m out, on every spot it could rise, it was refused and read a wall of none.
- `tour.ts`: `lab tour`, the game at 20 fixed stands as the player sees them (the square, the campfire, the hall
  from above, inside and after hero selection, every cottage's door, every house's room, each biome), held to another
  commit's pictures by `--ab=<commit>` (`463b90dfc` is the last drawn by three). Under three's removal the hall's
  floor, columns and dais stood at the world's middle, and no check pictured the hall from above. Each stand's frame
  is drawn twice at one moment (`drawFrame`), the eye's adaptation held, and the two held to each other: held by
  `G.paused` instead, a stand over the shoulder showed the pause menu. A door's stand is set up once and then turned:
  `inVillage` again left a run already left, its Escape opening the lobby's pause menu. A module an A/B's other
  commit hasn't got (the engine's API) isn't imported here. `--canary` hides the hero for the second draw.
- `trail.ts`: the trail is read with the engine's bloom out (`TUNE.bloom` 0): the game's `holdBloom` holds three's
  passes alone, and the trail was read with its glow.
- `twins.ts`: the compiles' canary is a material of a blending, side and depth none else has together (as `compiles`'s):
  a flat-shaded Phong of its own made no pipeline under the engine, and went uncaught.
- `twinsBelt.ts`: the Twins' belt skulls (`lab twins --parts belt,bomb,poison,inherit,cost,beltPictures`). A throw's record is held by itself, never by its index in `SKULLS_THROWN`: the log keeps the last 16, and `compiles` waited 300 frames for a bomb whose index had run past its end. A cloud judged through a stun is thrown to land before the blast (`CLOUD_BEFORE`): landed after it, its ticks proved nothing. The floor's pictures in each view set the view up through `lab.setup` (`setView` alone came out top-down), and found a real leak: a bomb's skull and glow stayed lying for good where a set-up cleared the effects on its fuse.
- `uiBars.ts`: the bottom bar as a fight leaves it (`barsBusy`, `barsBusyTouch`): the health set by the lab's own
  hold (`lab.lifeShare`: set on the hero, it was full again at the next frame), each fill as drawn held to the
  page's share, its canary planted where the engine draws the bar alone and put back after (left, the touch
  state after it read the planted share as the page's, and passed).
- `uiCloudIdentity.ts`: the service's health is asked once a visit (`serviceHealth` in `loot/cloudApi.ts`), so the state forgets it before and after its stub answers: a state before it asked the lab's server, and Google's button stayed hidden in a run of every state, alone it passed.
- `uiDecision.ts`: the choice drawn by the kit is read off its panels (`decisionShown`), its unfolding finished by
  the kit's clock (`unfolded`: `finishMotion` and three frames; 60 frames stepped moved the scene behind it). The
  mouse over Bank is read right after `lab.mouseTo`, before any step: `lab.step` writes the lab's own mouse into
  the game's, and the game counted it over no UI; it moves the mouse beside Bank first, as a touch state before it
  leaves the game in touch mode, which a mouse's first move only ends. Its canary makes Bank unpressable
  (`POINTER_CANARY`).
- `uiNet.ts`, `uiStates/net.ts`: the network overlay's words are held to their own widths (`Panel.wordsWide`
  against the panel's drawn box): the kit draws a panel's words across its box, and its "Server" and "Partners",
  said by the full-width panel that draws the rule over them, were stretched ×2.2 across the overlay (from play on a
  phone, "boss panes messed up"). No state showed the overlay, so nothing read it. Words that stand in a column go
  in a panel of their own inside a row. Its canary says a heading the old way.
- `uiPerfAsk.ts`, `uiStates/decisionTouch.ts`: a canary's plant must land where it's judged: the prompt's moved to the window's top, onto the choice (moved down to the middle it left the choice on a 1080 screen, and went unseen on main), and the choice's padding is planted and judged on a short screen alone.
- `uiPerfLow.ts`, `uiStates/perfLow.ts`: the overlay's panels are found by the page's elements they're drawn for
  (`drawnFor` in `ui/kit/press.ts`), which main has, so `--ab` measures main's overlay too: through an export of
  `diagPanels.ts` of its own, main's side read "no overlay" and passed. Its rates are frames on the lab's clock's
  grid (15.625, 80 and 250 ms): at 1000/60 one side read 60 and the other 61. Mini's frame rate is said wrapped, so it
  has no `wordsWide`: its box is held to its words measured (`measure` in `overlay/paint.ts`).
- `uiSkillTips.ts`, `uiStates/skillTips.ts`: a slot the engine draws is reached where nothing of the page lies over
  its canvas (`reachable`). The state moves the mouse first, a move that moves (the mouse was left in the middle):
  after a touch state the game stayed in touch mode, the skill bar hidden, and main's side found 0 of 0 skills and
  passed.
- `village*.ts`: the village's checks' notes, a bullet a module, are [`VILLAGE.md`](VILLAGE.md), moved out
  of this file as it neared 60k characters: read it before changing one of those checks.
