# Rust engine: state

The state file of the engine's work, begun as an overnight run (2026-11-20). First on the branch `experiment/rust-engine` (PR #797). Since 2026-11-22 the engine alone draws the game (the last section).

- Engine: `G:\Git\bulwark`, private `VictorZakharov/bulwark`. Build: `bash scripts/build.sh` there, then copy `pkg/bulwark{.js,.d.ts,_bg.wasm,_bg.wasm.d.ts}` into `src/engine/pkg/`.
- Game side: `src/engine/bridge.ts` (the scene handed over), `src/engine/index.ts` (boot, canvas), the hook in `core/renderer.ts` `render`.
- Measure: `npm run lab -- rust [--village --hour 12] [--biome forest --foes 24] [--three]` (pictures in `tools/lab/out/rust`).
- From the owner (2026-11-20 evening): on this branch only the Rust renderer matters; baselines come from other worktrees.

## Swarm simulation

The optional planar crowd simulation in Bulwark adapts the Rust sidecar by [ShamanicArts in Last Stand PR #17](https://github.com/ShamanicArts/last-stand/pull/17) under the repository MIT license. Bulwark keeps its source and license attribution in its provenance record. The game passes typed columns to the existing engine WASM and keeps its JavaScript simulation as the default pending gameplay and rendering parity.

## The light in the air

Volumetric light and fog (#1179, Bulwark `gpu/volume.rs`): High 160 cells across, Medium 128, Low 96, none at Very low; 7.4 MB on the GPU, 0.23 ms of the desktop's frame at a phone's screen, a phone unread. `docs/agents/air.md`.

## What works

- The village, the forest, the crypt; hero, foes, skinned meshes; top view and first person (roughly).
- Sun and its shadow map, sky's halves, point lights, the village's lamps, fog.
- The post chain: an HDR target, bloom, the eye's adaptation, the game's grade.
- A material's own look as WGSL hooks (`custom.ts`); the village's meadow by it (`looks/meadow.ts`).
- Particles (sprites), overlays (three's canvas over the engine's), alpha maps, instanced meshes, batching.
- The engine with no browser: `lab rust --capture 512` writes a frame's tape, the engine's `replay` draws it in 2.5 s.
- The preview at pr-797 serves the wasm. A fight with skills ran in the lab on the first day's build (`lab perf`); not run again since.

## Measured (1080p, medians of 60 frames, shared PC)

| Stand | Renderer | CPU | GPU | Draws |
| --- | --- | --- | --- | --- |
| Forest, 24 foes | three WebGPU (day 1) | 6.5 ms | 5.3 ms | 142 |
| Forest, 24 foes | engine | 4.3 ms | 1.6 ms | 932 + 218 |
| Village, noon | three WebGPU (day 1) | 9.8 ms | 1.7 ms | 260 |
| Village, noon | engine | 3.5 ms | 1.75 ms | 226 + 327 |
| Forest over the shoulder, replayed natively | engine | 1.0 ms (no walk) | 1.2 ms | 340 + 227 |

The engine's rows have the trees it lacked before, the looks and the whole post chain. In the village nothing is left undrawn where the hero stands; in the forest one instanced geometry. Three's rows are the first day's.

## Direction (from the owner, 2026-11-21)

The engine outlives this game: "this game might fly, or it might not fly... but the engine will stay to make other games". So a change is judged by what any game on Bulwark gets from it, and by whether its cost stops growing with content ("if we focus on optimizing the game in its current state... when we add new content, it will become slow again"). A day of making this village's frame 5 to 30% cheaper a part at a time was the wrong direction: "I was hoping you'd extract some pieces into our engine, this way improving performance 5-10 TIMES (not 5-10%)". The targets: the screen's own pixels everywhere ("pixelated is not the way"), a phone at a stable 60 at High, 4K on integrated graphics at 60.

## Next: pieces the engine takes over

1. **Lights that never move, baked by the engine.** A lamp or a torch is worked out at every pixel every frame, up to eight a pixel with a shadow read each: 11 ms of a 19 ms frame in the hall at night at High (the lent 4080 as the phone), 16 to 20 ms on the phone itself. The game marks a light as still; the engine bakes its light and shadow once into a volume and a pixel reads it in one lookup, however many lamps a game has. Light leaking through thin walls is the thing to get right.
   **Wired in (2026-11-21, night):** the street lamps and the hall's torches are baked (`lightCache.ts`; this folder's AGENTS.md has the numbers): at night at High on the lent 4080 at 5760 by 3600, the square 7.9 ms to 5.4 and the hall 5.6 to 4.2. Not the whole of the 11 ms yet: each lamp is still the loop's within 3 m, and the places' own point lights (the hall's braziers) aren't baked. Next here: those lights, then the phone's own profile.
2. **A scene the engine keeps.** The page walks three's scene every frame and writes a record for every mesh (`bridge.ts` `walk`): 1 ms on a desktop, 3 to 5 on a phone, and the game's own culling for three on top (6 to 8 ms of update walking the village on the phone). What stands still is handed over once and culled in Rust; a frame reports what moved.
3. **The sun's shadow by layers.** The still world's map kept, what moves drawn over it: the map is kept whole only while nothing that casts has moved (`Plan::shadow_mark`), and a hero's idle breath moves him every frame.
4. **The pass at a share of the scene's pixels** (`gpu/low.rs`, a record's `LOW_RES`, a mesh's `userData.lowRes`) takes the fires' flames. The owner's rule is the screen's own pixels (but a dense screen held in the hand at Medium and Low, the Resolution on Auto, #1241: `docs/agents/shaders.md`): he was told it draws soft volumes alone at a quarter of them, blended back over a scene at full size, and that it's one switch (`TUNE.lowRes`). Smoke and glows could ask for it; nothing with an edge should.
5. **Four samples a pixel at High** (`samplesOn` in `core/renderer.ts`): the scene's two at High and Medium were drawn as one (WebGPU has 1 or 4), and the engine's frame had no antialiasing there; High asks 4 now, and a cut-out's edge covers a share of them (Bulwark 024c9c0, `cut_mask`). Left: the depth pyramid and the pass at a share of the pixels, both let go at 4 samples (`fit_depth`).

6. **The scene's depth drawn first** (Bulwark `set_depth_first`, `TUNE.depthFirst`, on): what's opaque and stands still shaded once a pixel. Proved in the engine's own lab (`lab depth-first`: 128 walls, 17.1 ms a frame to 1.6); here, the hall at night at High on the lent 4080 as the phone, its part is 3.7 ms and the frame 18.2 to 17.9.

**The architecture is Bulwark's `ARCHITECTURE.md`** (2026-11-21, from the owner: primitives whose cost content can't grow, each proved at scale in the engine's own lab before it's wired in here). Virtual geometry is built there and proved in its lab (`lab clusters`: 256 balls of 2 million triangles, 33 ms a frame as they are, 2.2 cut), with a first budget; none of it is in this game's frame yet: a record says nothing of clusters, the page's build has no builder, and materials that cut out, meshes that bend and clustered shadows aren't started. That wiring is next, then fields and occlusion.

**Virtual geometry and this game's frame (2026-11-21, evening).** Bulwark has since measured its graphs' errors
again, ended them in one cluster and left out what's hidden (16,384 balls of 2 million triangles: 46 ms to 1.6;
behind a wall 2.45 ms to 0.30: its `ARCHITECTURE.md`). Before wiring it in here the village's frame was counted
(`lab rust --village --hour 12 --census`, which lists the meshes in view by their triangles now): 934 thousand
triangles drawn, about 500 thousand of them the meadow's grass (moved by its look), 66 thousand the trees' leaves
(cut out), the heroes skinned, and 231 thousand in 140 meshes that could be clusters, 167 thousand of those the
trees' bark at 700 to 1,300 triangles a tree, each a handful of clusters already. Nothing here is a mesh finer
than the screen: clusters would take a few percent of the triangles of a frame whose time is its lights (11 ms
of 19 in the hall at night). Not wired in for that reason: what this game's frame wants of the architecture is
the light cache and fields (the grass). Virtual geometry waits for content that needs it.

## Left from before

- The looks left are small: the kit's hair tint, item glow, hood shade and shine cap; the water's share of the sky and capped glints; the paving's unrepeated maps; membranes and flames fading as their prop dissolves.
- The village at midnight reads brighter than three's.
- A look that moves its vertices casts no shadow (the grass, the meadow).
- `bridge.ts` is at 408 lines: split before more is added (the records' flags and casting are one job).

## Log

- 20:10 first frame: the village at night.
- 20:25 sun shadows from every opaque mesh, alpha maps, `lab rust --census --tune`.
- 20:35 draft PR #797, the engine the branch's default, `lab rust --three`.
- 20:40 overlays, particles, the see-through hole's numbers (unproven: no stand showed a hole).
- 20:50 look-alike materials shared: 1,807 draws to 887.
- 21:00 lamps; three's warm-ups and per-render hooks left out (boot 31 s to 23 s in the lab; the hero drawn upright).
- 21:05 the GPU's time was one stale reading a run: `lab rust` lets the browser go each frame now.
- Day 2, 07:25 a material's own look as WGSL hooks; the meadow drawn by it, matching three's frame at first sight.
- 07:45 the post chain (an hour lost to a black frame: a timestamp asked of a pass with neither end set; `lab rust` reports what the GPU says now).
- 07:55 the engine's core apart from its web shell; a frame's tape replayed natively in 2.5 s; a 2 s build for it.
- 08:30 the skies, the portals, the forest's moss, grass wind and shafts; instanced meshes left whole (the forest had no trees); colour-off meshes shadow-only (the hall was under a white shell, the owner saw it).
- 08:50 volumes, a clamped sampler and a premultiplied blend in the engine; the flames by the game's own WGSL.
- Day 2, later: the crypt's floor, embers, dazed stars; the foes' kit look, shared so bodies batch (forest, 24 foes: 932 draws + 219 for the shadow as before it, 4.5 ms CPU, 1.7 ms GPU; comparing all 192 of a look's numbers a piece a frame, the walk went from 3.2 to 4.7 ms); the fountain's water; looks that cast; an alpha map's repeat (the falls' streaks were 8 times too wide); a mark on the page while the engine draws.
- Day 2, 09:30 where a frame's CPU goes (forest, 24 foes, a loaded PC): the game's update 5.4 ms, the render 5.45 (matrices 1.75, walk 2.15, engine 1.1). Matrices made only for what moved and hidden places left alone, unchanged kit materials not described again: the render 4.25 (matrices 0.85, walk 1.8). Next by size: the game's update (the foes' `animate`, the hero's IK), which is game code.
- Day 2, 10:30 the owner played the preview: foes hidden (crowds on at the plain address), 5 to 20 s freezes at each change of place (maps read back to bytes, three pipelines a look), the hero a pace off his outline in the hall (matrices), the hall lit as outdoors (no shelter): all four fixed and pushed. A lantern's light moved out from its wall (the library's orange discs, in three's frame too). The pause menu offers the engine alone. Left from that play: the rooms darker than three's away from their lights, the hearth's and a desk candle's glow, the meadow "should look fancier" at High, the fight dipping to 115-120 fps, the performance overlay still showing three's counts (Draws 1), pipelines made ahead for a cold browser, about 170 meshes handed over again every 60 frames.
- Day 2, 11:40 second round of play. A report (Q8CV-74H0): 5.7 s and 1.3 s stalls with no script running, the browser waiting on the GPU's first compile of the engine's pipelines: places are handed over ahead now (`prepareAhead`: 30 ms a frame under the loading screen, 2 after), not yet proven on a cold browser. The GPU's copy of a canvas nothing had drawn on stopped the engine for good (wgpu unwraps the error): such a canvas is given a context first. The hall's roof stood black from above (the shelter had no height). The overlay's draws, triangles and GPU time are the engine's. Open: the game's own Opening bar at a house took 15 s in play (the rooms' and the heroes' builds behind the lobby; not measured against main), the lab's --cold run went in after 0.2 s; a 3.7 s first frame of the village on a --cold page; `update arena` 1.1 s as a place is shown.
- Day 2, 12:00 the freezes found in the real browser (`npm run stalls -- --scenario boot --js`): the warrior's wrist wrap casting rays for 11 to 14 s a build, the game's own, fixed on main the night before; rebased onto it. First visit to the village: the lobby at 9.2 s (25.3), no hold over 0.5 s (14 s); the cold village walked: no frame over 42 ms. A moving mesh's vertices written in place (170 meshes a second made anew in a fight, now none). Houses lit: the place's own point lights asked of the game (the engine saw none), a decay past 2 read as softness. Alpha maps alone copied on the GPU. Bulwark's gpu.rs split in five; the rule on file size. `lab rustcheck` 16 of 16 for each hero.
- Day 2, 13:30 third round of play: the hall's walls striped (its shelter's box ended on their inner faces: it reaches into them now); pipelines compiled aside by the page (`pipelinesAside.ts`: the browser's async call in wgpu's place, a draw left out till its pipeline is ready) and asked for by the warm-ups, so a skill's first cast makes none (2 to 4 s from play; cold in Chrome: 6,302 frames of Maelstroms, one over 100 ms); the engine at the quality level's samples and shadow map (a phone at Very low: 26 ms GPU, report H37Q-PEYK); the lamps' shadows (`lampShadows.ts`, Bulwark's gpu/lamps.rs). Beside production, cold: the lobby at 9.95 s against 13.35 s, the longest hold under the loading screen 0.99 s against 1.72 s: what's left under the bars is the game's own boot, proposed as a task on main. `lab rustcheck` 18 of 18.
- Day 3 (2026-11-21), the phone and the lamps. The S25 (Adreno, Vulkan) refused every pipeline of the depth drawn first (`VK_ERROR_UNKNOWN`), so nothing opaque was drawn: found by probes on the device (`depthProbe.ts`: tiny depth-only pipelines and rewrites of the real `fs_depth`), the cause `see_left` called with the surface's own colour inside it; a constant colour is passed now (Bulwark `shaders.rs` `DEPTH_PLAIN` / `DEPTH_HOOKED`), and a refusal falls back to one pass (`PIPELINES.depthRefused`). Foes glowed all over at Low and Very low (the glow map read only at the fuller levels). Heroes cast the lamps' shadows: 2 maps of the movers after the 24 still ones (`lampShadows.ts` `moved`), a light that takes away what the lamp lit where a mover stands between (`takers`, globals at 1032, `GLOBAL_FLOATS` 1048); its pass bumps `core.frame`, or a hero by a lamp is drawn by another skeleton's bones. Profile this spot keeps the GPU drawing between its timed frames (`Profile.idle`).
- Day 3, evening. `lab rust --skylight` (the camera turned to the sun or the moon, `--three` the same): the engine's disc, glow, stars and clouds are three's at noon and midnight; the sun stands 52.9 degrees up at noon, over the 26 the third person's camera looks up, so it's out of that view on both. `lab village --only heroShadowByLamp --renderer rust` reads on the engine now (it read three's blank canvas, held the lamps' shadows off by a switch the engine doesn't read, and `rust.castAll` kept him casting): his lamp shadow takes 15 to 86% of a patch by each of the 12 lamps, the canary 0%. **Open:** the same check's moon reading is 0% by every lamp on the engine (three: 5% at least), the patches the same to three decimals with the sun's shadow drawn and with nothing casting; the moon's shadows are drawn elsewhere in the frame (the fountain's). The phone's frame at Low in the square is 13.8 ms, lit shading 7.1 of it, unsplit; thinning in third person not reproduced; the desktop's 54 s boot (Z9WC-XBN0) unexplained.
- Day 4 (2026-11-22). Rebased onto main (a fresh worktree, `rust-engine-next`: the old one holds another session's uncommitted edits, kept as `.tmp/uncommitted-not-mine-2026-11-21.patch` there). The hero's moon shadow is drawn in play (a frame with `rust.shadows` 1 and 0 shows its shape), faint under the lamps' light; `heroShadowByLamp`'s moon reading, from straight over him, reads none on the engine or on three's WebGPU renderer, and pictures what it reads now: the measure's fault off WebGL, cause not found. Profile this spot splits the lit shading further (Bulwark's `look` 5 to 8: the baked light, the sun and its shadow's reads, the movers' takers, the fog); in the lab as a phone they are 0.3, 0.3, 0.1 and 0.1 ms of a 5.1 ms frame, the phone's own to come.
- Day 4, later. The phone's Very low profile in the village's middle (ZGYH-JYYS): the scene's own point lights 3.0 ms of 12.7. The campfire (16 m of reach) baked into the cache, read by a strength of its own within its reach (Bulwark `set_light_of_its_own`); not yet profiled again on the phone, nor looked at by night.
- Day 4, the grass. The phone's Medium profile (SF29-GSX4): the meadow 4.7 ms of 16. Its tiles were 8 a side on the engine (a look's numbers hold 80), whole tiles of blades sent to be dropped; now listed through the frame's rows (`RustLook.list`), 32 a side: 934 to 643 thousand triangles in the village's middle. Next, if the phone still says so: each blade's place made once, not at every vertex of every frame (a field the engine keeps). Owed: a scene in Bulwark's own lab that draws by a hook and a list.
- Day 4, without the phone. A blade out of its band or dropped by the mask leaves the vertex hook before the mask's reads and its shape (the same picture). By day, the lamps out, the light cache is read only within reach of the portals and the fire (Bulwark `set_lights_apart`; its lab: no pixel differs). Profile this spot times every mesh against an empty frame (the floor: 8.4 ms unlit at Very low on the phone). None of the three measured on the phone yet.
- Day 4, the grass's cost split. On the phone at Medium the grass fell from 4.7 to 3.7 ms with the small tiles (PSHZ-JAWP), the bloom was 2.4 ms (now at half its share on a dense screen). Before building a stage that places each blade once: two profile parts say where the 3.7 ms lies, the blades placed and none shaded (`grassShaded`), and the blades in the depth drawn first (`fieldsFirst`, Bulwark `set_fields_first`: shaded once a pixel, placed twice). Here, on a desktop GPU, the shading is over half of it. `lab profile --canary` on the engine fails its idle canary (not looked at whether it did before today).
- Day 4, what was left open, closed. The night pictures were night (moonlit, adapted): the campfire baked against live at 23 h differs by over 25 in 255 in 0.02% of the picture. The pictures that differed by 1% between changes were the sun moving with the real clock; at a held noon the cache read within the lights' reaches against everywhere differs in no pixel (`rust.cacheWhere`). `lab profile --canary` on the engine counted no idle frame on a GPU whose times come back within a frame: fixed. Bulwark's lab has `fields`: 64 squares as one counted draw placed from its list against a record each, no pixel differs. `bridge.ts` at 400 lines, its quality settings in `levels.ts`.
- Day 4, the furthest zoom out. From play on the phone at Medium, zoom 1.7: about 20 fps, 1.18 million triangles; its profile (AFWA-QQXG, the phone hot, its parts' baselines 17 to 36 ms): the grass 6.3 ms, 4.7 of them its blades' shading, in the depth first 1.0 ms less. So the grass's cost there is its shading, not its blades' placing. Two changes: from over 36 m up the ring from above is in 0.3 m cells (`ABOVE_FAR` in world/meadow.ts: 1.11 million triangles to 0.54 in the lab, the blades wider and streakier at that height), and below High the blades are lit plainly (Bulwark `Surface.plain`, `rust.grassPlain`: 2% of the picture differs by over 10 in 255, none by over 25). `lab rust --zoom`. Neither measured on the phone yet. The village's fog of what he can't see is still not ported.
- Day 4, the fog over what he can't see, ported (`sightFog.ts`, Bulwark's gpu/sight.rs): each surface fogged by its own place as it's lit, from the game's rays and roofs' map; beside three's frame behind the cottages the wedge is the same. Not looked at: a house's inside, the hall shut to him, a door seen through; the particles aren't fogged. Its part in a profile: 0.7 ms of 4.3 here. From play: the grass in larger cells from far above taken back out ("I dont like that we change grass to this on high zoom outs"), the blades lit plainly kept; Powered by Bulwark off the lobby's logo, kept on the loading screen. Open: "grass used to be fancier on high before (webgl)".

## The queue and the inventory, as of 2026-11-22 night: worked through

From play, each fixed and held (`lab rustcheck`, 33 checks, or the engine's own demos):

- [x] The hall's walls' tops striped: the shelter's side read a hair off the surface.
- [x] The hall's floor lit in squares: a ground cell's lights counted, none left out (`lab rust`'s line).
- [x] Smoke and flames shown in the fog: the particles and what's light alone are hidden where he can't see.
- [x] The fog along a wall he hugs: a face turned to him is read a little off itself (Bulwark's `sight` demo).
- [x] The sun's shadows missing everywhere: the shadow camera's projection was three's default.
- [x] One grass formula (`world/meadowOne.ts`): a blade is its finest cell's whatever ring or view draws it, coarser
  levels subsets of the finer, thinned by the eye's distance alone. The far zoom 1.01M triangles to 0.53M.
- [x] The paving's repeat (#819): its unrepeated maps ported (`looks/paving.ts`).
- [x] High's tufts ported.
- [x] The sun's shadow redraws only what moves (two maps: the still world kept, movers over a copy).
- [x] From the phone's report 6CP6-4XFR (Medium, the village from above, 15.9 ms): the fog over what he can't see
  was 2.4 ms of it, up to 19 reads a pixel. Drawn into a map round him when his rays change, read once a surface
  (Bulwark's gpu/sight.rs). Not yet read on the phone.

The inventory of what three showed that the engine didn't:

- [x] The bug report's screenshot, photo mode's look and shot, the blood round the edges at low health.
- [x] Hair cards lit on both sides, the fur's sway, painted signs held under the bloom, `nearGlow` on plain effects.
- [x] The kit's look whole: hair tint, a worn item's glow, the hood's shade, the shine's cap.
- [x] Hands: dual-quaternion skinning (the engine's, a material's flag), triplanar maps (the kit's look).
- [x] Floor relief on the crypt's cobbles and the forest's floor (`looks/relief.ts`).
- [x] The water's share of the sky by the hour, its glints softened and capped; the falling water's.
- [x] Glow particles dimmed near the eye, the two softnesses.
- [x] Flat shading, `polygonOffset` towards the eye, bump maps, clear coat, sheen. A metalness map apart from a
  roughness map: none of the game's materials has one.
- [x] Membranes, flames and beacons fading as their prop dissolves (`RustLook.fades`).
- [x] The places' own casting lights (a biome's two, a room's hearth and chandelier): the four nearest drawn into
  the lamps' maps (`lampShadows.ts` `keepOwn`). In the village their baked light in the cache is still unshadowed
  past 3 m of them.
- [x] Every class's skills cast on the engine (`lab rust --cast`, 18 casts): nothing left undrawn, no shader refused.
- [ ] `TUNE.castAll` kept: still things that receive the sun's shadow cast it too (the game's merged casters are
  shown by a hook of three's the engine never runs). Small props cast where a level would keep them from it.
- [x] HDR screens: ported (Bulwark 46c9460, `core/hdr.ts`; `lab light --hdr`).
- [ ] The 4070 Ti's boot of 44 s (80NM-443E): not reproduced. It was sent from the PC the lab was loading at the
  time; the phone's boot the same day was 11 s with no stall over 0.9 s. Pipelines are made ahead already
  (`ahead.ts`).
- [ ] Not looked at beside three's frame: the hero selection screen, each biome's boss, a death's dissolve, co-op's
  ghosts and colours, the fog inside a house, in the hall shut to him, through a door.
- [ ] Seen and left: the hall's porch ceiling lit warmer than three's; High's tufts a little paler than WebGL's; the
  campfire's bloom smaller than three's; a clear coat's and a sheen's share of the surroundings is a guess, not
  three's own.

## 2026-11-22, late: the slow loads, Very low, the hall, and what was set beside WebGL

Fixed, each with its measure:

- [x] The 44 and 48 s loads on the 4070 Ti (80NM-443E, BM6R-CTRB): the page loading under another window. A
  browser gives a hidden page no frames and its timers a second apart, and the boot waits on both between its
  steps. `core/hiddenBoot.ts`: until the loading screen has left, a worker stands by every frame and short timer
  (`?bootPace=0`: the boot as it was). `npm run stalls -- --scenario boot --covered`: 23.4 s a first visit and
  26.3 a return, to 8.9 and 7.8; uncovered 9.5 and 7.8 as before. No cold cache reproduced it (`--variants
  newShaders`, `--restart`, `--headed`: 7 to 14 s each). The game's shared code, every renderer's.
- [x] A slow boot's report says what it waited on: the loading screens' waits for pipelines among the boot's
  steps (`PIPELINES.notes`), how long the GPU's process took to answer, the engine's device. Those waits share
  12 s in all (they were 15 s each).
- [x] Very low's grass (from play: "why I see different grass on very low?"): thinned by the root of the level's
  spread. A close view on a phone 181k triangles to 338k (Medium 766k).
- [x] The hall of heroes too dark on the phone: the plain levels had no highlight and read no roughness. Bulwark
  gives the baked light a plain highlight there (`lit_plainly`); the sky's share under the roof 0.9, set against
  WebGL's frame. A hall's frame's mean of 255: 42/34/28 against WebGL's 43/35/30 at High, 38/32/27 against
  42/34/29 at Very low (its floor was 1.3, WebGL's 13).
- [x] The thinned roof a milky band over the hall's floor from above: what blends keeps the cube of its share.
- [x] Rough iron black out of every light's reach: a metal mirrors the sky at any roughness.
- [x] Small still things cast the sun's shadow by the level (`minCasterRadius`), not at every level.
- [x] The sun's shadow on a phone, 1.8 ms of 15.9 (6CP6-4XFR): the whole still map was copied each frame something
  moved. Put back where the movers were alone (Bulwark `gpu/sun.rs`). Not yet read on the phone.
- [x] Set beside WebGL's frame and matching (`lab rust ... --webgl`): a house's inside over the shoulder and from
  above, both biomes' bosses (`--boss`), fallen foes (`--foes 5 --dying 30`), the hero selection screen
  (`lab ui --states heroes --renderer rust`), an armoured hero.

Open:

- [x] (fixed 2026-11-22, the last section) The hall's column bands and its torches' cups are not drawn from above (drawn over the shoulder; WebGL
  draws them, three's WebGPU thinned). Not the thinning (the iron taken out of its list), not the depth drawn
  first (`rust.depthFirst=0`), not a hidden object (`lab rustcheck` counts none). The columns are a blended kind
  (`hallColumn`) whose depth the game draws by a twin that writes no colour, which the engine takes for a
  caster alone: the next thing to try.
- [ ] The phone in the hall at Very low: 24 ms of GPU from play's overlay (63 fps). Needs its Profile this spot
  there; nothing of it is measured.
- [ ] The phone's frame at Medium (6CP6-4XFR): the grass 2.3 ms and the bloom 1.2 untouched.
- [ ] The village's grass is lighter and yellower than WebGL's from above; the crypt's cobbles lack WebGL's
  moonlit gleam; a house's shadows under its furniture are softer.
- [ ] Not set beside WebGL: co-op's ghosts and colours, the fog through a doorway.
- [ ] Bulwark's `hidden` demo failed one run in three under a shared GPU by under ten pixels: given a tolerance,
  its cause not found.
- [x] HDR screens: ported (Bulwark 46c9460, `core/hdr.ts`; `lab light --hdr`).

## 2026-11-22, evening: the wall's cone, the white ground, the loading steps

Fixed:

- [x] The hall's front wall fogged from end to end with the hero before it (from play, "the wall that is fully
  visible to player should not fog up"): the engine thinned by the room's width, as the game did before #760.
  Bulwark's `see_sight_cone` thins a wall where it hides floor he sees, by his sight's map. Set beside WebGL's
  frame from above at the terrace's edge (`lab rust --village --at=-1.6,-11.6 --view top`, and `--webgl`): the wall
  whole but for the doorway's cone in both. The engine's cone reads its own map (soft), WebGL's the rays: their
  edges aren't the same to a pixel.
- [x] The village's ground white after a load: a map handed out blank while its worker makes it is painted with no
  word to its texture, and the engine met it first on a loaded PC. Handed over again when its picture's size
  changes (`lab rustcheck`: a map painted late, canary `rust.mapsBySize=0`). The cause is read from the code and
  checked by that; the white ground itself was not reproduced here.
- [x] More loading steps (seven more names), the lobby's warm-up telling its own.
- [x] A first visit's "Forging the arena" waited 0.83 s on the GPU's process, the bar still: the logo's link asked
  after at once. First asked 2.5 s in: 216 ms at most, `npm run stalls -- --scenario boot` passes its budget.

Read, not fixed:

- [ ] The 4070 Ti's boot of 21.7 s (4B6B-BYK7): its JS bench read 24.4 ms (under 10 when the PC is free), a frame
  held 6.7 s with 117 ms of script in it (the GPU's process busy), the pipelines waited on for 5.5 and 2.7 s. The
  same build boots in 8 to 10 s here traced. Not told apart from the PC's load.
- [ ] The phone at the fountain, Low, 3120x1440 (QYAB-63AD): 15.2 ms a frame, 66 fps. The lit shading 9.0 ms, of
  which its named parts are 4.4 (the fog of sight 1.2, the sun 0.9, the baked light 0.7, the point lights 0.7, the
  movers' lamps 0.6); the sun's shadow 1.0 (was 1.8), the bloom 1.3, the grass 1.1. The other 4.6 ms of the lit
  shading is in no part: the next thing to try is a lit shader made for the plain levels alone (its shine, coat,
  mirror and sheen compiled out, not branched round), picked at boot as three's WebGPU path picks its own.

## 2026-11-22, night: the white ground's cause, the drop as he sets off

- [x] The village's ground white, its grass gone (the evening's fix was not it): a material with a look of its own
  asked for the look's maps as it was first met alone, and kept the blanks the game hands out while a worker paints
  them. `Materials.lookId` asks every frame (`lab rustcheck`: a look's own map marked changed is taken again,
  canary `rust.looksByMaps=0`). Confirmed in play. The lab's dev boot never showed it: its maps always came first.
- [x] 70 frames a second as the hero set off, then 144: five shader modules (the other heroes' skills) first met
  together behind the lobby. Handed over under the loading screen (`otherHeroesSkillsAhead`). `npm run stalls --
  --scenario walks --url "this?village=1" --return`: worst frame 222 ms to 28. A pipeline or a shader first asked
  for in play is said among a report's boot notes (`PIPELINES.late`).
- [ ] The crypt entered from the village, a production boot (`stalls --scenario boot --url "this?village=1"`): its
  east path 126 of 255, its west 34, where WebGL's (`&renderer=webgl`) read 10 and 12. Not the baked light
  (`&lightCache=0`: the same), not the maps (the engine holds them as painted). Runs with `rust.points=0` and
  `rust.shadows=0` read dark, but were pictured with the hero already dead and another camera: they prove nothing.
  Next: picture both renderers at the same moment (`--before` a fixed wait from Start).
- [ ] The phone over the shoulder in the village at Very low (J0RW-1EP5, SSB2-NWEB): 16.8 ms, 60 fps; 40 to 72
  walking; 509 to 545 thousand triangles. The grass 8.4 ms taken out, its shading 1.7 of that: the rest is placing
  blades, and the first two rings (to 16 m) are the finest cells whatever share is kept, so a blade dropped by its
  rank still costs its vertices. The lit shading's plain levels already skip their costlier parts by branches: a
  shader compiled for them alone saves little unless the sun's highlight is made plainer too, which changes the look.

## 2026-11-22, late: the grass placed once

- [x] Each blade placed once a frame, only those shown drawn (Bulwark's `place_hook`, gpu/placed.rs; `looks/meadow.ts`
  split into placing and shaping). The village over the shoulder at Very low: 57,676 blades kept of 154,752 counted,
  585 thousand triangles to 328; the picture the same (0.02% differs by over 10 in 255 against
  `--tune rust.fieldsPlaced=0`). `lab rustcheck`: the grass goes through the pass, its canary; Bulwark's `lab fields`:
  the two ways one picture. A production walk (`stalls --scenario walks --url "this?village=1" --return`): nothing
  compiled in play, 143 frames a second to the yard (one run of three had two frames of 229 and 208 ms as he set
  off, not seen again).
- [ ] What it saves the phone: not measured. Its profile's part "the grass placed at every vertex, as it was" says.
  If a phone's GPU refuses the pass, the grass is gone there: `rust.fieldsPlaced=0` in the console puts it back.
- [ ] Its buffers are 48 bytes a blade counted, half as much again for room: 11 MB at that stand. Next, if the
  phone's memory says so: room by the blades kept, or a blade in 32 bytes.
- [ ] Next for the grass: a blade's place is the same every frame (its root, its height, its lean); only whether
  its distance shows it changes. Kept by tile, the pass would read it instead of making it.
- [x] The grass placed once, on the phone (F1N7-RPT9, over the shoulder at Very low): the grass 3.1 ms of a 14.4 ms
  frame (it was 8.4 of 16.8), 1.5 of it its shading. From play: "no drop in perf when viewing behind the shoulder".
- [x] "phone still lagged after walking, fps dropped to 30" (64P8-0VPK, from above at Very low): 88 frames a second
  to 34 to 43, three's passes over the engine's frame 10.9 ms a frame of its GPU (1.5 in the recordings before).
  Three's canvas is cleared by its first draw now, not by a pass before it (`clearOverFrame`, `rust.overCleared=0`
  the old way, a profile's part; `lab rustcheck`). On the phone: the line after next. Left: the
  two canvases laid one over the other while a label or an outline shows, and the outline's edge, 49 reads of its
  mask a pixel of the outlined thing's box. Both go when the engine draws the overlays itself.
- Not it: Auto's trial of Low in the same seconds. A trip to Low and back leaves the frame's GPU time as it was
  (`lab rust --village --view top --boot verylow --level low,verylow`: 0.71 ms before, 0.72 after). Stepped
  through with no frame drawn between (the lab's own stand), the frame after read 1.25 to 1.49 ms in 4 runs of 7,
  its picture the same: not explained, and not what play does.
- [x] The overlays' canvas in one pass, on the phone (TD5N-H10K): three's passes over the engine's frame 1.5 ms
  (10.9 before), 81 to 87 frames a second moving from above at Very low.
- [x] "still lags after move" (the same recording): four frames of 92 to 275 ms in a second as he set off, the other
  heroes readied as he neared their hall (a build of 143 ms in one task, their meshes and maps handed over at
  once). Asked for as the boot ends now, a return's alone (`main.ts`), no boot time added here. From play on the
  phone: "Gone". Its report after (F3Y8-M4TG, from above at Very low, walking): 83 frames a second, the worst
  frames in play two of 42 ms, three's passes over the frame 0.4 ms. Left: a hero's build is one task, and
  what's handed to the engine in a frame has no budget.

## 2026-11-22, the engine alone

From the owner: "we dont need webgl fallback, wegl and old webgpu paths should be removed", "we absolutely do
not intend to support the old way of rendering".

- [x] The address picks no renderer (`core/rendererChoice.ts`): the engine, on WebGPU. An engine that doesn't
  start fails the boot, and the loading screen says where the browser has no WebGPU.
- [x] The branches for three's WebGL renderer and for three's WebGPU renderer drawing the scene are folded out
  of the game and the tools; the lab and stalls ask for no other renderer.
- three's WebGPURenderer was the engine's host then: the labels' and the outline's canvas, the portraits (all the engine's now, #973). The
  comparisons with WebGL above (`--webgl`, `--three`, `&renderer=webgl`) can't be run again from this tree:
  `--ab` against a commit before this one is what's left of them.
- [x] The hall's column bands and torch cups from above: a shaft was drawn over its own band, all that blends
  being drawn the farthest first by its middle. What the game thins by blending is drawn before the rest of what
  blends, the larger first (Bulwark's `THINNED`, its test in `plan::tests`); a band is a hoop, open at its ends.
  No check of the game's own pictures it: `lab rust --village --at=0,-20 --view top --hour 12` is the look.
- [x] `lab rustcheck` as the mage: the hero's own two lights were counted among the scene's still ones.
- [ ] Still open from above: the crypt entered from the village, its east path too bright (not looked at again);
  the village's grass lighter than it was on WebGL, with no WebGL left in this tree to set it beside.

## 2026-11-22, the plain levels' own lit shader (off until a phone times it)

- [x] An Adreno 810 at Very low in the village, from above (4YT2-QTZW): 38.5 ms a frame on the GPU, the lit shading
  11.9 of it, no one part of it large. Bulwark can draw the plain levels by lit shaders made for them alone
  (`set_plain_only`, `lit_source`'s `PLAIN_ONLY`: each read of the level a constant, so the normal map, the coat and
  the sheen, a point light's shine and the shadow's three other reads are compiled out, not branched round).
  `rust.plainShader` switches it, **1 by default** since the S25's five profiles at Very low each saved 1.4 to 2.7 ms
  by it (SBW3-8M8S 2.2, VCE0-7NZK 2.7, BVTG 1.6, MDV7 1.4, JEZY 1.4, BK2E-00NC 1.8); here (a 4070 Ti) the porch's
  frame at 5760x3240 reads 4.62 ms against 4.87. The Performance tab's Profile this spot times it at Low and Very low
  ("the lit shader whole"). `lab rustcheck`: the two draw Very low's frame as one (0.00% of its pixels apart), with
  72 pipelines of their own and none made switching back and on again; the canary, the plain ones forced at High,
  changes 23% of the frame. Each making's pipelines are kept through the switch.
- [x] A switch of the making in play leaves nothing out (`plainSet.ts`): switched at a level change it made every
  pipeline met again (72 here), each compiled aside with its draws left out meanwhile, which a phone takes seconds
  over. Now the other making's pipelines are made aside first (the engine switched there and straight back in one
  frame, `pipelinesOf` catching what that asked for), the frames drawn on by the making in use, and the switch made
  by the first frame after they're all made; Auto judges none of the frames between (`rustSwitching`). Under the
  loading screens it switches at once, and it's told ahead of the warm-ups as the samples are (`rustPlain`), so a
  boot at a plain level makes the plain ones alone (`lab rust --boot verylow`: 80 pipelines, as main).
- [ ] Bulwark clears a layer's pipelines (`ONE_LAYER`, the hall's porch roof) at every `set_plain_only`, and makes
  them again at their next draw, compiled aside: after a switch in play the roof's layers are left out for the frames
  they compile (two switches for the making aside, one for the switch). Bulwark d6e1c3e keeps them per making,
  swapped with the spares, and makes a set's at the switch itself (`lab layers`: natively, 1, 1, 1 places with them
  after a frame, a switch and back); it reaches the game with the next pkg.
- [x] A counted draw placed ahead (the meadow's blades) was drawn while its pipeline still compiled: the stand-in
  left out `draw` and `drawIndexed`, not the indirect draws, and the GPU refused the whole frame ("No pipeline
  set"), every frame until the pipeline was ready. Found by the check above; on main it's met where a level
  switch changes the samples. `pipelinesAside.ts` leaves the indirect draws out too.

## 2026-11-23, a scene the engine keeps (first form: what stands still)

- [x] Bulwark 369ff75: `keep`, `set_kept_flags`, `show_kept`, `drop_kept` (kept.rs). Kept records are taken into
  a frame's plan by 16 m ground cells, a cell out of both views passed by whole. Its own lab (`lab kept`): 262,144
  still posts, the engine's frame on the CPU 8.6 ms as records, 0.44 kept.
- [x] Here (`kept.ts`, `TUNE.kept`, on): what the game declares still (`standStill`, `mergeStill`) is handed over
  once. `lab rustcheck` 40 of 40: the frame the walk draws to the pixel, hidden meshes gone and back, the audit's
  canary found.
- [x] The doorways' cull run under the engine (`cullForEngine`, `TUNE.doorways`): in the hall 579 records to 503.
- **It doesn't move this game's frame yet**, and the phone's reports of the day say why it couldn't by much
  (G82F-ZNNE, TPRV-JMH7: the GPU 14.7 ms a frame, the render's CPU 2.3 to 4): from above at Very low 106 of 555
  records stand still as declared. The render here is 2.0 to 2.2 ms either way, of it the walk 44% (a material
  asked a mesh 24%), the engine 24%, the matrices 14% (`lab rust --village --hour 12 --boot verylow --frames 600
  --profile=draw`).
- [ ] What's left of the walk, largest first: the heroes' pieces, some 70 records each with a material of its own
  (the kit's look asked `moved` a piece a frame), three heroes in the scene from above (the two on the hall's
  dais, 133 records, off screen behind its roof thinned); the ghost 46; the dummies 33; the parts that hold a
  light and so aren't frozen (the gates, the chest, the fountain, the candles: about 100). A character as one
  record with its pieces' rows the engine's is the next piece (this file's "Next", and animation with it); a
  character's bounds stated so the bridge passes it by whole out of both views is the cheap half.

## 2026-11-23, the white ground on load, a third cause

- [x] From play on the 4070 Ti, main b48f685 (8YEZ-W9ZG): the lobby shown at 17.5 s, its boot notes "47 made, 8
  compiling; waited 3809 ms, 9 left". The loading screens' waits had used their shared 12 s (4.3 s on the hearth's
  pipelines, 4.3 on the fight's, the PC busy with two sessions' lab runs), and the lobby was shown with pipelines
  its own frame draws still compiling: their draws are left out, and the sky's colour stands where the ground is.
  The boot's last step now draws the lobby's frame until it sets no unready pipeline (`sceneReady`, 10 s of its
  own); what it's shown without after that is named in the report's notes.
- `lab rustcheck`: with 15 new pipelines held back the frame set 9 unready and 44% of it was left out (the
  village from above: the ground and the buildings gone, the grass standing on white); the wait ended only once
  they were let go. Not seen: the owner's own frame, which the report doesn't hold. Whether his 9 were the ground's
  is read from the notes of the next such report.

## 2026-11-23, a character as one record: counted first, not built

- Counted before building (`lab rust --nobody`: every body on a skeleton hidden, the frame timed with and
  without): the village from above at Very low has 2 bodies in view, 58 shown meshes (12 moved by bones, 46 hung
  on a joint), 35 materials, 64 joints. One hero alone is 81 meshes, 38 materials, 4 skeletons, 67 thousand
  triangles.
- With them hidden the render's CPU is 1.70 ms both ways (the walk 1.0 to 0.9); over the shoulder at 2880 by 1800
  at 2, 2.30 to 2.20, the GPU 3.00 to 2.98. **The bodies are about 0.1 ms of this frame's CPU**, so their walk
  taken into the engine can't move it by more, here or by a few times that on a phone whose frame is its GPU's
  (14.7 ms, G82F-ZNNE). Not built for that reason. The engine owning a body's joints is still what animation in
  the engine needs: build it when that is the piece, not for the frame.

## 2026-11-23, the frame by its parts

- [x] Bulwark 569b454: `set_breakdown`, `breakdown`, `breakdown_names` (gpu/parts.rs). A frame asked for stamps
  every pass at its start and end, draws the scene as a pass for each run of its draws of one kind, and gives what
  runs between two stamped passes to the part that claimed it. `lab parts` there: 96 walls, opaque then blended,
  99% of the frame in their own part, the parts adding up to the frame (29.0 ms against 28.9).
- [x] Here: `src/perf/gpuParts.ts` reads it (the median of 24 frames), a profile's report leads with it, `lab rust
  --parts` prints it. `lab rustcheck` 42 of 42: a frame broken down, 15 passes, is the frame as it is to the pixel.
- The village at night, Very low, the ranger at -0.7, -10.5, 2880 by 1800 at 2 on the 4070 Ti (3.1 ms): opaque
  still meshes 40%, blended and added 16%, the page's shaders 12%, the grade 11%, the depth drawn first 8%, bloom
  4%, counted instances 3%. A phone's is the one to act on: its next profile carries it.
- [x] Bulwark 83c8489: each of the page's shaders by itself within its part (`breakdown_by_shader`, named here by
  `Bridge.shaderNames`), a lamp's face and the light cache's bake stamped and timed apart from the frame they're
  sent ahead of, the sight map's pass. The pause menu's list shows the rows.
- From the owner's phone (MDV7-B29A, before the shaders had rows of their own): 20.8 ms of parts, the frame 23.3;
  the page's opaque shaders 8.39 ms (40%), blended and added 3.87, opaque still meshes 3.28, the grade 1.77, the
  depth drawn first 1.64, counted instances 0.85, bloom 0.72. Here that first row is the paving's shader
  (`paving-unrepeated`) and the meadow's (`meadow-sward`): the phone's next profile says which.

## 2026-11-23, what blends, counted: the hall's roof thinned to nothing

- The phone's frame by its parts (BVTG-0HZ8, Very low, 3120 by 1440, stood before the hall): 21.0 ms of parts, the
  frame 20.8; blended by the engine's own shader 6.23, opaque still meshes 3.41, `paving-unrepeated` 2.36,
  `meadow-sward` 2.16, `kit` 1.77, the grade 1.51, the depth first 1.44, `meadow-blades` 1.05, bloom 0.59.
- Counted at that view (`lab rust --blended`, its camera by `--zoom 0.5 --turned 178`): what blends covers 2.2
  screens of pixels there, 1.6 of them thinned to nothing and dropped pixel by pixel: the hall's roof, three layers.
- [x] `rust.goneWhole`: what's thinned to nothing whole is left out (kept for its shadow). The frame there 4.68 ms
  to 3.82, the same picture. `lab rustcheck` 43 of 43.
- [x] Bulwark 2281f60, `ONE_LAYER`: layers that blend drawn the nearest alone. Off here (`rust.oneLayer`): no gain
  over the cottages, and their roofs stand darker.
- [ ] Still drawn and dropped there: two things thinned whole by 0.81 with a room of their own (0.76 of the screen).
  Next by size on the phone: the opaque still meshes, the paving's and the meadow's shaders.

## 2026-11-23, later: a house thins by his sight

- [x] One rule for a house from above (the owner's, after two wrong tries): a pixel of its roof, gables or walls
  thins only where the line of sight through it ends on ground he sees; whole otherwise. Bulwark abe6452 and the
  commit after it. Pictured round a cottage from four sides, at the library's door, in the hall, by night.
- [x] A pixel thinned away dropped before its surface is made: blended 1.49 ms to 1.12 at the phone's view.
- `rust.goneWhole` applies with the fog off alone now; `rust.oneLayer` stays off (it changes the hall's inside,
  17% of that frame, and loses the cottages' gables).
- [ ] No check of its own holds the rule: `lab village`'s roof checks read three's ghost pass and don't run on the
  engine (the suite's port is on the branch `lab/village-on-engine`, unfinished).

## 2026-11-25: what a boot compiles

From the owner's boots (31 to 134 s on the 4070 Ti; 0362-BGN4: a 13.4 s frame as the lobby showed, 6ZRY-E01Q: the
GPU's process answering after 33.6 s): the browser compiles each module's entry point whole, its pipelines that
differ by states alone coming back in a millisecond or two (`lab programs --cost`, both readings). A module a look
and an effect, and `LAYER_PART` read by the shading: 33 fragment stages, 13.6 s of the GPU's process. The looks
joined into one module, the effects into another (Bulwark's `join_shaders`), `LAYER_PART` read by the vertex stage:
13, 4.2 s, 102 pipelines to 72. `lab programs` holds the count to 16 with a canary.

That is the lab's reading, each pipeline compiled alone. In Chrome itself (`npm run stalls -- --scenario boot`) the
joined looks first made the boot slower: pipelines asked for all at once don't share a stage's compile, so each of a
module's compiled it whole, and the joined module is the larger (the GPU's process 68 s till the lobby against
main's 57, the lobby 4 s later). Now a stage's other pipelines are asked for once its first is made
(`compileOnce.ts`), and Bulwark makes a shader's module only as a pipeline of it is first asked for (the joined looks'
own were parsed, never drawn with): the GPU's process 20 s till the lobby on a first visit against main's 40, 10 s on
a return against 30, the lobby shown at the same time or sooner (10.1 s against 10.2, 7.2 against 7.6).

- [ ] Left: the flames, the embers and the meadow's blades a module each (about 1.2 s); the plain levels' set is
  compiled the same way and not counted here (`--boot verylow`).
- [ ] The owner's next boot report to read: whether the GPU's process still holds the page.

## 2026-11-26: three's renderer out of the game (#973)

The engine's canvas is the page's one (`bootRust` adds it to `#game`; `G.renderer` is `core/screen.ts`, its size and
pixel ratio, no drawing), and the labels and the outline are drawn by the engine over its graded frame. Gone with
three's WebGPURenderer: its device (the page held two), its canvas over the engine's (left out of the page's frame
with nothing to draw, it still took the pointer), its passes' timer (`perf/webgpuPasses.ts`), its pipelines' hooks
and its compile of the overlays' passes. The uncapped frames' fence waits on the engine's queue: on three's device it
never waited for the engine's frame. `lab rustcheck` holds the page to one canvas taking the pointer, with a canary.

- [x] 284 of 583 files still import three (its maths, its scene, its node materials' modules): the next stages.
- [x] HDR output: the engine's canvas made in extended range, the grade's HDR (`core/hdr.ts`, Bulwark 46c9460).
- [ ] The lab's hooks round three's `render` (the skip-draw, `perf`'s canary doubling, `villagePortalNight`'s count of
  renders) reach nothing under the engine: kept optional for `--ab` against main, each to read the engine instead.

## 2026-11-26: a UI kit in the engine, the first panel on it (#973)

The UI moves off the page as the labels did. Bulwark lays out a tree of the page's panels by taffy's flexbox (MIT,
read before use, `=0.15.1`, its flexbox alone: 113 KB of the wasm, 43.5 KB gzipped; with its grid and block, 320 KB)
and draws it in one instanced call after the labels: rounded boxes with borders, fills top to bottom, shadows, and
the labels' atlas for text (`ui.rs`, `gpu/panels.rs`; the page's `engine/ui.ts`, the game's `ui/kit/panel.ts`). The
frame's GPU clock ends at that pass where it draws: the labels, the outline and the panels are the frame's time now.

- [x] `lab panels` (Bulwark): 64 to 4,096 slots of a stash's grid. On the 4070 Ti at 1080p a layout from nothing is
  0.13 to 4.1 ms (a microsecond a slot), a look changed a twentieth of that (laid out not; every row painted
  again), the GPU's frame 0.03 ms more with 4,096. Percents of nothing: the gain is the page's own layout, paint and
  canvas left out, which a frame of the DOM's HUD pays and this clock never saw.
- [x] The run's target frame on it (`ui/targetFrame.ts`; `#target` and its rules gone from the page). `lab ui
  --states target --ab`: its box 384x52 at 113 on both trees, the name, its line and the boss's look as main's
  pictures; its canary aims away from every foe.
- [x] Clicks: a press on the engine's canvas over a panel is the panel's (`ui/kit/press.ts`), standing for a button
  of the page's kept out of sight. The wave's badge and the choice after a wave are on the kit (`ui/waveBadge.ts`,
  `ui/decisionPanel.ts`), their rules gone from the SCSS: `lab ui --states run,decision,decisionTouch,perfAskBreak,
  summary,waveAfterDuel --ab` holds their boxes to main's within a px (the choice 716x242 against 717x243, its
  touch buttons 55.0 px tall against 54.5), on a phone's 844x390 at 3 too; the mouse over Bank is shown on it and
  counted over the UI (its canary: Bank made unpressable); `lab bosswave` clicks Continue on the canvas. Not drawn:
  the unfolding's flare and sweep, and Continue's spinning key while it's sent (a pulsing dot).
- [x] The bottom bar on the kit (`ui/bottomBar.ts`, `hotbarPanel.ts`, `slotFace.ts`, `frenzyPips.ts`; the bars',
  the skill bar's and the Frenzy's rules gone from the SCSS): a panel shows a picture painted with the canvas (a
  slot's face, a fill), a box sweeps round from the top (Bulwark: a cooldown), a slot shows its tooltip and takes
  no press. `lab ui --states run,hudTouch,barsBusy,barsBusyTouch --ab` holds its boxes to main's (the bar 73.9% of
  the window wide, the skill bar 33.9%), its pictures alike at full and as a fight leaves it (low health, short
  energy, a cooldown); each fill as drawn held to the page's share (its canary a share never followed);
  `skillTips` opens every slot's tooltip by the mouse (7 of 7), `cursor` by the Alt cursor. Not checked in a
  picture: the Frenzy (the lab's warrior holds a weapon), a slot's glow as it's cast.
- [x] Text that wraps (2026-11-27: `kit/wrap.ts`, `lab kit`).
- [ ] The rows are painted again whole for any change (a twentieth of a layout): kept by panel when a large panel
  (the stash) changes often.

## 2026-11-27: the rest of the UI onto the kit, a census (#973)

What's still on the page, by its markup (`src/ui/html/`, `src/ui/screens/`) and its styles (`src/ui/styles/`,
265 KB of SCSS, some 1,900 rules, on 2026-11-27). Each part is ported rule for rule into typed panels
(`ui/kit/AGENTS.md`), held to the commit before it by `lab ui --states <its states> --ab`, its rules taken out of
the SCSS. In the order they're taken: the kit's own pieces first, then what shows in a fight, then the lobby's.

- [x] The guide's portraits drawn by the engine (`sceneApart`, `ui/guide/portraitDraw.ts`).
- [x] The kit: text that wraps at its panel's laid-out width.
- [x] The kit: a panel that scrolls, its children clipped to it.
- [x] The kit: a text field (the page's input kept out of sight, its value and caret drawn).
- [x] The minimap's column (`ui/minimapColumn.ts`: the place's name, the minimap in its bezel, the objectives, the
  spoils) and the training's tracker in it, beside it or afloat (`ui/trainingPanel.ts`); the pings read the drawn
  minimap (`ui/ping.ts`). `lab ui --states run,villageHud,villageHudTouch,hudTouch --ab` at 1920x1080, 844x390 and
  751x298 holds their boxes to main's; `village --only minimapOut` and `tutorial` read the drawn boxes. Not drawn
  yet: the spoils' bump as a rarity's count rises. The rooms' two-round pipelines, asked by the walk once the lobby
  shows, counted as compiled in play and failed the tutorial (6): asked behind the lobby now (`ahead.ts`).
- [x] The run's banner (`ui/bannerPanel.ts`: its keyframes' fade and rise, not its 0.96 scale): `lab ui --states
  banner --ab --fresh`, held half way, its box main's (267x124). The lab's settling finishes the kit's animations
  too (`settleAnimations`), and leaves a paused one of the page's as it's held.
- [x] The crosshair, the charge ring and the look hint (`ui/aimMarks.ts`): `lab draw --class ranger --views third
  --ab` holds the crosshair's pictures to main's as it's drawn, at its beat's height and bold, its beat and drift
  read off the engine's (`CROSSHAIR`), both canaries caught.
- [x] The status row over the health bar (`ui/statusRowPanels.ts`, #1045's `ui/statusRow.ts`): the page's row laid
  out as a ghost (`.kit-ghost`), so its tooltips open by hover, a tap and the Alt cursor on its own elements;
  `lab ui --states status,statusTouch,statusLobby,statusAlt,statusGuard --ab`, the row's boxes main's to the px.
  It replaced the ward and ale row the kit drew (`ui/buffsPanel.ts`, taken out).
- [x] A duel's score and result (`ui/duelPanels.ts`: their text and the result's box css px, as main's never scaled
  them): `lab ui --states duelHud --ab --fresh`, their boxes within 2 px of main's. Main's note has old-style digits
  (its `font` shorthand), the drawn one lining. A name too long for its column is squeezed, not cut with an ellipsis.
- [x] The party's frames (`ui/partyPanel.ts`): `lab ui --states perfParty,coop,coopTouch --ab`, `#party`'s box
  main's (the state's partners now made with the game's own markup, `tagFor`'s), `lab portraits` reading the
  drawn card. The overlay atlas keeps 2 px clear round each slot: a label filling its slot was sampled with a row
  of the slot under it, and the cards' words were underlined in the bar's red.
- [x] The downed note, the revive prompt and touch button, the watching bar (`ui/downedPanels.ts`): `lab ui
  --states downed,downedTouch --ab`, every box main's; `lab coop --scenarios walk` taps the bar's buttons where
  they're drawn. The touch revive is held through the kit's presses (`Pressable.held`). The prompt's key cap
  keeps its drop shadow, not its glow.
- [x] The overlays down the left (`ui/diagPanels.ts`, `netLogPanels.ts`): `lab ui --states perf,perfMini,perfGraph,
  perfParty,log,logLobby,logTouch --ab`, Mini 220 px as main's, the log within 0.7% of its height; `#diag` is still
  placed by the page (its clearance, a finger's place), the panels following its offsets. Full is 3% shorter than
  main's, whose grid wrapped "Foes / Proj / Fx" onto two lines. `lab log`, `lab cursor` pass; `lab touchpad` and
  `lab overui` fail on main alike (the developer panel open over the stick; Hedgeward's key over the UI).
- [x] The chat (`ui/chatPanels.ts`): `lab ui --states chat,chatOpen,chatTouch --ab`, every box within 3 px of
  main's (main's Send showed the system's cursor); `lab coop --scenarios chat` types, sends, shuts and fades it.
  The kit's presses keep the field's focus where main's prevented `pointerdown` (`Pressable.keepsFocus`).
- [x] The touch controls (`ui/touchPanels.ts`: the stick, the skill buttons, the round buttons, the village's Use,
  Bag and Map): `lab ui --states hudTouch,buttonsTouch,buttonsRunTouch,villageHudTouch --ab`, every box main's and
  each button pictured beside main's; `lab touch`, `lab tap --class mage`, `lab longpress` pass. Their page elements
  stay laid out and take the fingers (`.kit-ghost`: painting nothing by a filter, so their opacity still says
  whether they show), the panels standing where each is laid out; an icon of the page's SVG is drawn as it's styled
  (`kit/svgArt.ts`). A fade of a round button's opacity isn't followed: shown or not.
- [x] The damage meter, the sit hint: the world's labels already (`overlay/`, drawn by the engine's overlay pass),
  no element of the page's to move.
- [x] The kit: a screen ported as a typed style sheet (`ui/kit/sheet.ts`: rules keyed by the SCSS's own selectors,
  matched by the page's `matches`, each element a panel following the page's hidden markup, its buttons pressed on
  the engine's canvas; the shared controls' rules in `ui/controlsSheet.ts`).
- [x] The village's card (`ui/villageCardPanel.ts`: a portal's, the training grounds', the chronicle's, the duel's
  menu, the great ledger): `lab ui --states cardPortal,cardTraining,cardChronicle,cardDuel,cardRecords --ab`, the
  ledger 973x669 as main's, the chronicle within 3 px, the portal within 3; a segmented button stands 1.4 px taller
  than main's, so the duel's card is 11 px taller (479 to 468). On a phone held sideways the duel's Begin button
  spans its row where main's is as wide as its words. `ui --states clicked` presses Leave where it's drawn; `lab
  training` passes; `lab practice` fails on main alike (fanShot's cooldown, Hedgeward never cast).
- [x] The tooltip and the item's sheet (`ui/tooltipPanel.ts`, `itemSheetPanel.ts`; the modals' backdrop and box
  `modalSheet.ts`): the tooltip laid out and placed by the page as before (`.kit-ghost`), its cards drawn where it
  stands, over every other screen; the sheet's box as wide as its cards ask. `ui --states tooltip,skillTips,
  skillTipsTouch,sheetTouch --ab` pass, the sheet 667x214 against main's 666x218 on a phone, 667x361 with a card
  longer than the window; its canary caught.
- [x] The lobby's panels (`ui/lobbyPanels.ts`, its sheets `lobbySheet.ts`, `stashSheet.ts`, `loadoutSheet.ts`: the
  rail, the key bar and spellbook with each slot's face painted as the skill bar's, the equipment and its doll, the
  attributes, the stash, its chips and its filter lifted over the doll, the slot focus's light, the stowed panels'
  fade and slide). The page's handlers hear the pointer as before (`kit/forward.ts`: a tooltip, a right-click, a drag
  between the stash and the equipment, a long press); the crest stays on the page. `lab ui --states lobby,glow,
  litTouch,sheetTouch,skillTips,skillTipsTouch,tooltip --ab` pass, every box within a few px of main's (a phone's
  stash grows to the panel's foot); `village --only wornStaysOn`, `tutorial` and `tutorial --touch` (a phone's),
  `touch`, `tap` pass. Not drawn: the stash's fade where a row is cut, the glow's arc and sheen (motion alone), an
  item's glow past its border, a picture's brightness on hover (its fill and border are lit instead).
- [x] The summary (`ui/summaryPanel.ts`), the prompts (`ui/toastSheet.ts`: the performance report's ask, the
  duel's), Install (`ui/dialogsSheet.ts`). Left on the page, as they show over the loading screen: the full screen
  prompt, the update toast, the turn-me cover. The save slots' delete and cloud dialogs move with the save slots (a
  dialog over a page screen can't be drawn under it).
- [x] The pause menu (`ui/pauseSheet.ts`, the keyboard and the mouse `controlsHelpSheet.ts`, the colour picker
  `colourPickerSheet.ts`; the kit's ticks and sliders `kit/formControls.ts`): `lab ui --states pause,pauseSettings,
  pausePerformance --ab` at 1920x1080, 1024x700, 844x390@3 and 820x1180@2, every box within 0.5% of main's (a
  phone's Performance tab with a profile scrolls 22 px in its pages' cell, main's 25); volume, the colour wheel,
  advanced graphics, the kept tab pass.
- [x] The bug report (`ui/bugReportSheet.ts`; the kit's text area `kit/field.ts`, a `pre`'s lines `kit/keptText.ts`):
  `lab ui --states bugReport,bugReportTouch --ab` pass, the form 54.7% of the window's width as main's, 56.9% of its
  height against 56.3%. A short screen's grid is the right column's two halves as boxes of their own, the picture
  placed under what was expected from the drawn boxes.
- [x] Photo mode stays on the page: the kit draws on the engine's canvas, which a photo is, so its panel would be in
  every shot; it shows only while the world is posed and moves nothing each frame.
- [x] What the kit costs a frame (`lab ui --cost`, `tools/lab/page/uiKitCost.ts`, its canary a 3 ms tick): every
  sheet followed its page each frame, the pause menu 6.2 ms of the main thread on this PC standing still. A tree
  follows only when what it reads changes now (`kit/sheetDirty.ts`): 0.1 to 0.2 ms standing still in every state, 0.3
  to 3 ms a frame after a change. The labels' atlas held every text's slot, shown or not (57% used at boot, full
  after opening the bug report twice: the engine's fault): a text not seen gives its slot back (15% at boot). The
  stick's area and the ghosts took the pointer over a modal the kit draws: a finger on the pause menu's left half
  moved the stick (`_base.scss`).
- [ ] Seen failing on main too: `lab ui --states target` run after the lobby's states (the frame not shown);
  `glow --canary`'s two loops (the glow check reads the page's CSS loops, which the lobby's port stopped: to read
  the kit's).
- [x] The save slots (`ui/savesSheet.ts`, its grids `savesGrid.ts`; the cloud's bar and its two dialogs
  `ui/cloudSheet.ts`): `lab ui --states saves,savesHeroes,cloudIdentity --ab` at 1920x1080, 844x390@3 and 820x1180@2,
  the panes, the heroes' cards and the bar as main's (the identity 368x87 px against 369x83; the phone's to the pixel
  but for the body's fade where its scroll cuts it, not drawn, nor the slots' glide as the cloud moves them);
  `savesHeroes` (new: slots 2 and 3 with played heroes, given back after) and `saveDelete` (new: its field drawn with
  the focus, DELETE arming the button, its canary KEEP typed). `lab cloud` and `cloud --google` pass, their clicks
  where the kit draws each control (`clickDrawn` in `node/cloudDevice.mjs`), the kit given its frames after each
  resize. Fixed on the way: the village's crest, left on the page, showed WARDENHOLLOW across the screen's title (hid
  under a kit screen or modal now); a modal typed into on a phone stood against the window's left edge (the kit's
  box is a column: its top is `justify`), the bug report's too; a box lifted over the screen took no press where it
  lay over a later column (the bug report's picture's tick on a phone: the hit test tries lifted boxes first over the
  whole tree); a `<br>` broke no line; an email address reached past its pane (`anywhere`).
- [x] How to play (`ui/helpSheet.ts`, the controls `controlsHelpSheet.ts`, the rules `helpTextSheet.ts`): `lab ui
  --states help --ab` at 1920x1080 and 844x390@3, its buttons and keyboard within 0.1% of main's; the mouse's
  callouts show their skills' pictures (the pause menu's too), the rules' bold words bold.
- [x] Hero selection's panels (`heroesSheet.ts`; the choice on the hero stays on the page).
- [x] The village's map (`villageMapSheet.ts`): `lab ui --states villageMap --ab` at 1920x1080 and 844x390@3, the
  names where main's stand and its pictures alike (a faint seam, a column 3% darker, where two panels meet); both
  canaries caught (one name laid on another; the map held opaque as he walks, its write refused).
- [x] Play together and its rooms (`ui/coopSheet.ts`, the room's view `coopRoomSheet.ts`): `lab ui --states
  coop,coopRename,coopTouch,coopRoom,coopRoomTouch --ab` at 1920x1080, 844x390@3 and 1024x700@1, the room dialog
  548 px tall against main's 544 (683x289 both at 1024x700), and 820x1180@2; `lab rooms` and `lab friends` pass,
  every canary caught (the friends' planted through the dialog's sheet, `plantInCoop`, and its text read where the
  engine draws it). Kept apart from main's: the backdrop's blur, CSS `order` on short screens (the portrait after the
  colour), the badge's pill, the cards' flat fill, an open place's edge solid, not dashed, and the stats' columns
  some 13 px off. Fixed on the way: `#readying` lay over a drawn modal; an intro's words beside a link ran past its
  column (a word box's widest word is its least width now); a `:has()` on what's inside a kept element kept its first
  answer (a rule's match is cached by the element's and its parents' keys: such rules are box functions).
- [x] The talk with the village's folk (`screens/talk/talkSheet.ts`, the face in its oval `folkFaceSheet.ts`, which
  the merchant's will take): `lab ui --states talk,talkTouch --ab` at 1920x1080 and 844x390@3, the card within a px
  of main's, each reply a finger's height on touch; `lab talk` and both canaries pass.
- [x] The ale's Drink and Put down and its notice (`screens/drink/drinkSheet.ts`): `lab tavern --parts touch --ab
  --screen 844x390@3`, the buttons where main's stand; `--parts touch,boost,eyes` and `lab houses --canary` pass.
- [x] The trade between two players, its ask and its last word (`screens/trade/tradeSheet.ts`): `lab coop
  --scenarios trade --pictures`, both trades by clicks and by taps and the window on all six screens by mouse and
  touch (its `--ab` can't load main's side: the lab's scene is the engine's API there, `sceneApi.ts`).
- [x] Odo's trade (`screens/merchant/merchantSheet.ts`, his face `folkFaceSheet.ts`): `lab merchant --ab` at
  1920x1080, 844x390@3, 820x1180@2 and 1024x700@1, the lines the same and the pictures alike; its canary caught.
- [x] The guide (`ui/guide/guideSheet.ts`, its pages `guidePageSheet.ts`, a hero's `guideHeroSheet.ts`, its paints
  `guidePaint.ts`, its room's lengths `guideRoom.ts`): `lab ui --states guideKeys,guideBoss,guideTips --ab`, its
  close button within a tenth of a percent of main's, the legend's page 560 px tall to main's 556 (629 before its
  margins collapsed as CSS's do, `marginCollapse.ts`); a phone's and an upright tablet's pages with nothing past
  them. Its cost: a hero's page is some 1,900 elements, made in steps (`inSteps`, 80 a frame, its top first) and
  its words laid as one picture a line (`runLayout.ts`), the labels sent a row at a time (`overlay/atlasRows.ts`)
  and at most 150 painted a frame. G's frame is 66 ms of script here (main's whole frame 35), the page's first
  steps and the pictures beginning the frame after; `lab guide` reads 103 to 117 ms for its longest moments on the
  shared PC loaded at 70 to 90% by other work (its bound is 100), from 194 to 850 ms a page before.
- [ ] The loading screen (styled before any script runs: the last, if at all).

## 2026-11-28: against main, and what's left in the update (#973)

`npm run lab -- perf voidLance --class mage --biome crypt --wave 36 --screen 1440x778@2 --quality verylow@1120320
--throttle 4 --ab=c0db18979`, three rounds of 88d45788d (main's side kept from one), the median frame in ms:

| | main | this branch |
| --- | --- | --- |
| standing: the frame | 59.2 | 52.0 to 53.4 |
| standing: the update | 11.7 to 12.4 | 13.0 to 13.7 |
| standing: the render | 21.3 | 15.0 to 15.9 |
| casting: the frame | 65.5 | 55.6 to 56.8 |
| casting: the page's work | 35.2 | 30.1 to 30.7 |

Unslowed, the frame is 13.5 against 17.5 standing and 14.1 against 23.0 casting. The build's code is 4.29 MB
(1.53 gzipped) against main's 5.69 (1.86).

- The update is still 5 to 17% over main's. Part of it is a move: world matrices made as they're read are paid for by
  the poses and the IK that read them, where main made every one in its render.
- The rest is a node's watched vectors: its position, quaternion and rotation are a second hidden class beside the
  plain maths, and V8's maths call sites see both (`.tmp/shapes-bench.ts`: 13.5 ms a round plain alone, 21.2 with
  watched ones mixed in).
- Two ways out were tried and reverted (`src/engine/api/AGENTS.md`).
- Taken out of the update today:
  - the foes' clearance grid patched where a prop breaks, not made whole (06e6f0e3d, `lab navgrid`);
  - the kit's roots and scrolling panels kept as sets, not found by a walk each frame (9c2b93cd5);
  - a whole write of a node's turn no longer making the other turn fresh first, only to overwrite it (aa7e96a7d:
    `resetPose` ran at twice main's cost, within the noise after).
- rustcheck's two regressions from the material watch fixed (8a08363a0):
  - a material is polled while a map of its is a blank placeholder (the village's white ground on a loaded PC);
  - the see-through switches are in the frame's key (unseen meshes kept their solid flags).
- [ ] The update at or under main's: the shape of a node's vectors is what's left, and needs a design that keeps
  reads as cheap as a plain field's.
- Taken out after (f3cac2dff, read in `lab perf ... --profile` against the run before, `profileread --against`):
  - the polled materials' maps asked last (`polledEachFrame`: 472 ms of the run's polling to 260);
  - the minimap's box and the scrolled panels' views read as last laid out (`holdLayout`: 234 ms to 80);
  - the hall's floor test (`hidesSeenFloor`) run from above alone, never in a fight (198 ms to none);
  - rubble lying still not composed or sent again (196 ms to 135), `lineClear` a box test first (141 to 52);
  - labels sent to the atlas from where they were painted (Bulwark ac5f7fd: `sendRow` 588 ms to 432).
  - `profileread --callers <fn>` says who calls a function, by its time under each: the tool these were found by.

## 2026-11-28: the animation moved into Rust whole (#973)

From the owner: "move whole system to Rust". Ported function by function the drape ran no faster in wasm than in the
script (363 us a call in the page against about 255 native, `lab drapetape` and Bulwark's `drape`): the gain is in
whole systems on flat data, one call a frame, not in single functions.

Census (wave 36, the Crypt, CPU slowed 4 times, profiled): the models' `animate` is 3.3 s of the run's 15.8 s of
frames, about a fifth. The foes 1.4 s (four kinds, up to 38 at once: each kind's own pose 30 to 60 lines, the cost the
leg IK, `ik.ts`, some 1,600 lines of code run for each), the mage 1.9 s (0.65 the drape). The heroes are most of the
code (the warrior's pose about 2,000 lines) and read world matrices mid-pose 180 times a frame (the warrior's).

Order, each step held to the script's results call for call by a tape of its real calls replayed in Rust (as
`drapetape`), within a tolerance (V8's and Rust's `exp`, `sin` may differ in the last bit), each call from the tape's
own state so nothing builds up:
- [ ] the ground's height and the body's motion (`world/ground.ts`, `entities/movement.ts`)
- [ ] the shared rig's per-frame helpers and the anatomy's clamps (`rig.ts`, `anatomy.ts`)
- [ ] the leg IK and the look (`ik.ts` `LegIK`, `LookAt`): the foes' cost
- [ ] the four Crypt foes' poses, then the other foes and bosses
- [ ] the joints' world and skin matrices made in Rust, handed to the engine with no node written
- [ ] arm IK, hands, glance, sit, cloth (`armIK.ts`, `hands.ts`, `glance.ts`, `sit.ts`, `armor.ts`, `hood.ts`)
- [ ] the heroes: mage, ranger, warrior

## 2026-11-28, night: the arms in Rust, and the party's frame by its parts (#973)

The target is the 12 FPS report's laptop: a party of four at wave 36 of the Crypt, Very low, 25 FPS at the least (40
ms). Its stand-in here: `lab perf voidLance --class mage --biome crypt --wave 36 --crowd 3 --partners 3 --quality
verylow@1120320 --screen 1440x778@2 --throttle 4`. Played as the laptop (`--device laptop`, the CPU this PC's at its
own speed) the same scene's GPU is 17.5 ms standing and 18.6 casting (54 to 57 fps), the page's work 11.7 and 14.2:
the stand-in's slowed CPU is the harder target.

- **The arm IK is Bulwark's** (`motion::arm`, a port of `solveArm` step for step; `entities/models/rustArms.ts`, on by
  `armsRust.on`): the arm, its goal and the body packed into one array a call, its memory a wasm `ArmMemory` a
  shoulder. `lab armik` solves every call both ways and compares every joint: the ranger over the shoulder 15,216
  solves within 1e-12, the mage through the eyes within 4e-16, its canary caught. The player's stage 13.4 ms to 10.5
  standing, 12.1 to 10.6 casting, at 4 times.
- **A foe's set-off is asked first** (`crowd_may_set_off`): `setOff` made the root's world matrix and copied it into
  the engine for every foe every frame, though walking legs give the phase back as it is. The foes' stage 6.9 ms to
  5.1.
- **The drape's boxes by comparisons** (Bulwark's cloth.rs): `f32::min` and `max` are libm calls in wasm (their NaN
  rule), a fifth of the drape's own time in its loop over every point.
- **The census counts only while a harness asks** (`MaterialsLooked.on`, `KIT_MOVED.on`, set by `bodyRecords.ts`):
  read on the first drawn frame it said every foe's material was first seen; read on a steady second frame, of 147
  materials asked a frame 67 are described again (32 plain unlit, 15 kit looks moved by their version, 19 looks with
  no test of their own, the portals' among them).

The stand-in now: standing the page's work 41.5 to 43.2 ms (46 to 51 before tonight), casting 48.0 to 48.9. The
render's parts (`lab perf`'s line): the scene placed 6.9 to 8.8 ms, its records written 7.6 to 8.8, the engine's
own 5.3 to 6.0. What's left, from a profile with the engine's names kept (`CARGO_PROFILE_RELEASE_STRIP=false`), each
at 4 times a frame:
- the foes' pose programs interpreted (`motion::program::run`) 2.5 ms, the leg IK under them 1: the scripts keep
  `* 1` and constant terms so each line rounds as the script's did, which a fold must keep exact (signed zeros);
- the materials asked (`materialStamp`) 3.6 ms, what changed sent again: no one cost in it;
- the drape 4 ms over the four heroes, its geometry held to the script's;
- the WebGPU binds (`setVertexBuffer`, `setIndexBuffer`, `setBindGroup`) 1.7 ms: one buffer a mesh, bound again for
  each mesh drawn (a shared buffer for many meshes would bind once);
- the foes' navigation fields (`getField`, a Dijkstra over the grid, one a frame) 1.1 ms;
- the labels painted and copied into the atlas, under 1 ms on the page, 1.4 MB a frame to the GPU's process while
  Void Lance strikes (105 KB standing).

Later the same night (Bulwark 9a635d5, the game's b49d3dede), each exact, the poses, matrices and cloth points the
same to the bit (each held by its native replay or a test of its own):
- **A pose program's ops on the stack's top in place, and a joint already dirty marks nothing under it** (`Rig::moved`
  marked the whole subtree on every write, so the hips' six channels walked the body six times; a joint is cleaned
  only after every joint over it, so under a dirty one all are dirty already): a body's pose replayed natively 7.65
  to 6.38 us.
- **A node added or let go keeps the nodes' order** (Bulwark's nodes.rs): it was sorted again by depth whenever one
  came or went, which a fight's effects do every frame, a quarter of `place`. Its test adds, lets go and moves nodes
  at random for 400 frames against an order made afresh; its canary (no count of the held nodes under a slot taken
  again) fails at frame 5.
- **The drape's clamp and a column's tuck without libm** (`fmax`, `fmin`, `cos` are calls in wasm): the hero's drape
  in the page 193.9 to 184.2 us a call (`lab drapetape`).
- **A foe's slot's casting kept on its mesh** (`bodies.ts`): a WeakMap asked of every slot a frame was 0.6 ms of it.

The stand-in, twice: standing 41.7 and 40.2 ms (the update 20.5 and 19.9, the render 22.0 and 21.9: the scene placed
5.4 and 5.6, its records written 7.8 and 7.6, the engine's own 5.6 and 5.3), casting 48.4 and 45.6 (the render 26.0
and 24.9). The player stage 10.2 to 11.5 (the partners' copies 1.5 to 1.8 each, posed one frame in two at Very low,
the hero 3.5 to 4.3), the foes' 4.9 to 5.9. Standing is at the target's 40 ms; casting is 6 to 8 ms over it, most of
that the render (the scene placed and its records, 1 to 1.5 ms each more than standing).

Towards morning (Bulwark 105921f, the game's 0cced2d10):
- **A pose program's stack is sized once, its top an index** (da3b8c4), and **a node left as it was placed isn't
  made again** (105921f: its numbers to the bit, its shown flag and its parent's matrix as last placed; a 300-frame
  random test against all of them made again, its canary failing at frame 2).
- **A plain material whose version moved and came out the same is kept as described** (`materialId` returned before
  `keepPlain`, and `stillPlain` failed for it from then on), and **the elites' aura rings share a material a colour**
  (`sharedAura` in `enemy.ts`): 32 to 25 plain materials described a frame. `lab perf`'s census names the materials
  whose version moves, by mesh; the rest are effects fading on their own clocks.
- **`lab armik` starts each call from the script's memory** (`startAlike` in `armIK.ts`): left to each its own, the
  two-hander's slant (glided by a parabola's least through three costs) carried rounding from frame to frame, 8e-10
  apart going into the first call they parted at, 1.9e-2 a thousand calls on. Held alike, 11,488 solves within
  4.1e-13; a memory one keeps and the other doesn't fails, with a canary of its own.

The stand-in, side by side (the PC's state moves it by up to 5 ms over an hour, so only runs side by side are
compared): standing 41.2 against 41.4 ms, casting 45.8 against 45.7. Standing is at or near the target's 40 ms;
casting 5 to 7 over it. Where casting's frame goes (the cast window's profile, the CPU 4 times slower): the render
about 22 to 25 ms (its records written 7.7, the scene placed 5.7 of which the foes' poses in Rust most, the engine's
own 5.5), the update about 20 (the three partners and the hero posed 7 to 8, the drape the largest piece of that, the
foes 5 to 6). What's left is spread: no single exact cut over a millisecond was found in the records or the materials.
