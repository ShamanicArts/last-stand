# `tools/lab/node`

- `coop --scenarios colours` checks colour changes alone, sharing `openTogether`, `Pair.run` and the ordinary delayed links, then a Settings change during a run. Do not use `Pair.until(() => true, N)` to wait N frames: it returns after one turn. The live picker changes, host conflict rejection and Any must agree on every page's actual dyed cloth; the canary introduces an unannounced duplicate. A three-player fixture may already occupy a requested test colour: choose genuinely free palette IDs before deliberately racing for one. It runs alone, not mixed with combat scenarios.

The lab's Node side: the commands, a module each (`commands/`: their options and their work on a side, and what several share, `optionKit.mjs` and `commandKit.mjs`), the command line reading them (`options.mjs`), those that run on a side (`commands.mjs`), COMMANDS.md's list made from them (`commandDocs.mjs`, `lab docs`), the session and its sides (`session.mjs`, `side.mjs`: a tree served by a Vite dev server of the lab's own and booted in a page), the other commit of an A/B and its kept side (`commits.mjs`, `sideCache.mjs`), the browser and the scripts every page runs first (`browser.mjs`), the server and its supervisor (`server.mjs`, `supervisor.mjs`, `serverProcess.mjs`, `client.mjs`, `codeStamp.mjs`), the verdicts (`compare.mjs`, `pictures.mjs`), `--profile` (`profile.mjs`, `sourceMaps.mjs`), co-op's link and judge (`coop.mjs`, `coopJudge.mjs`), `check` (`check.mjs`; the order its sessions take the jobs in and its `--plan`, `checkQueue.mjs`; its reports against another check's, `checkReports.mjs`), the lab code each command runs, for the A/B's kept side (`labCode.mjs`), the commands running in processes of their own that `lab stop` stops (`running.mjs`), `pwa` (`pwa.mjs`, its builds served as Pages serves them by `staticHost.mjs`), `live`'s page kept between steps and its steps (`live.mjs`, `liveLog.mjs`), and the sheet, a probe's files, errors and paths.

The rules across the game are the [root AGENTS.md](../../../AGENTS.md), the lab's own [`tools/lab/AGENTS.md`](../AGENTS.md).

- `googleWindow.mjs` runs `cloud --google` through real controls and the static callback with intercepted OAuth responses. Every saves request is handled locally; no player data or Google service is used. The fixture verifies a boot marker survives, the callback imports no game assets, and the original nonce alone finishes. Server OAuth validation stays in `server/saves/test/google.test.mjs`.
- The Google fixture plays HTML fullscreen with instance-level spies, never native fullscreen or keyboard lock. It checks exit-before-open, restore on success/game Cancel/native close/provider cancellation/service error, refused restore on the next interaction, windowed preservation, and native close before a deliberately held address request answers. Keep popup closure coupled to returned focus and a callback grace period; a detached OAuth window handle alone must not cancel.
- Browser waits inside the cloud fixture use timed polling: the lab parks requestAnimationFrame, so Playwright's default waitForFunction polling can time out while the desired dialog is already visible. A redirect fallback is intercepted with a same-origin HTML response; aborting navigation gives Chrome's error document no sessionStorage to verify.

- A new command is a module of its own in `commands/`, its options and its work (each option checked as it's read, so a misspelt one stops the command before anything boots), with its page side in `page/commands/` and `page/`: `commands/AGENTS.md`. It touches no shared file.
- A script `browser.mjs` serializes into the page can use nothing from its module.
- A normal boot runs the lab clock's parked animation frames in the page until the requested warm-ups finish (`warmAll` in `side.mjs`: a frame, then a task for what it set off, then the next). The reveal switches that clock to manual before `Lab` exists; merely polling `allWarm` deadlocks every warm-up waiting on its next frame, and a frame a poll from Node (16 ms and a round trip each) made the warm-ups 23 to 27 s of a 45 to 52 s boot. Cold/first boots still leave background work for the command to exercise. Each boot's line says its steps' seconds (`bootSteps.mjs`).
- What can be tested without a browser is, in `test/` (`npm run lab:test`).
- A change to this code restarts the server under `lab:serve` (its hash, `codeStamp.mjs`, is sent with every command).
- Keep generated output and other checkouts out of Vite's watcher (`UNWATCHED` in `side.mjs`). `tools/stalls/out` can hold hundreds of thousands of browser-profile files: watching it kept the lab busy for minutes and used gigabytes before a picture. If a boot stalls, profile the Node process and check its file traversal before repeating the run; do not delete saved output or references to make it faster.

## Notes by module

What's learned about one module or folder here goes in this list, one bullet a note, led by the module's name in
backticks (`` `merchant.ts`: ... ``), in its alphabetical place, never at the end: two PRs appending at a file's
end touch the same lines and conflict (`npm run check:sorted` holds the order; the root's Workflow).

<!-- sorted -->
- `checkProgress.mjs`: `lab check` says each busy session's task, its time against its usual and what it's doing
  every 30 s, and gives up a task gone hung (its session closed at most 15 s and opened afresh), so a check ends: a
  job's line came only as it ended, and two checks on the lent PCs said nothing past their first line in 10 and 20
  minutes. What a session is doing is `LabSession.phase` (`doing`, set as `run` boots a side and runs the command).
- `coop.mjs`: a scenario that steps one page's frames alone (a `callPage` that plays, as `floor-pick`'s views do)
  calls `Pair.resync()` after it: that page's clock on the link ran on alone, and what it sent then came due on the
  others as many frames late. `floor-pick`'s second pick never reached the host within the 150 frames it waits, its
  first did, and the scenario read the game as broken in whichever view came second. What comes on the page's own
  time is waited for with the pair stepped together (`untilHall`, `pressBack`): the hall of heroes' screen came after
  its 180 frames on the lent laptops, Back was pressed on nothing, and "Host's lobby showed no name on its floor to
  drag from" failed there, on main too.
- `devices.mjs`: a device is played at more pixels a css pixel than it has (its ratio times the square root of its
  GPU's factor), so what the game decides by the screen's density it would decide wrong: `screenTunes` tells it the
  device's own (`denseScreen.held`, `denseScreen.ratio`), which `playAsDevice` puts ahead of the command's tunes.
  Each is led by `?`: a tune set only where the game has the tunable (`setTunes` in `page/lab.ts`), so an `--ab`
  against a commit from before it still runs. Without them a phone played at Medium drew the whole inflated screen
  where the phone draws 0.75 of its own each way (#1241; `test/sceneShare.test.mjs` holds both).
- `gpuScripts.mjs`: the page scripts that watch the page's WebGPU devices, each serialized into the page (`PAGE_SCRIPTS`):
  `shaderCodes` keeps each shader module's code for `programs --cost` (the game keeps none), and every module made with
  the constants each pipeline gave it for `naga`, `gpuUse` the most of each
  limit the devices have used for `programs --limits` (the engine asks its adapter's own limits, so nothing refuses
  past the defaults here). They key an A/B's kept side too (`labCodeOf` adds what `PAGE_SCRIPTS` reaches).
- `inputScripts.mjs`: the input's events are heard by the lab before any of the page's own listeners
  (`heardFirst`, a page script, `window.__labHeardFirst`, which `inputHandled` in `page/lab.ts` waits on): its own
  listener, made as a measure runs, came after the game's, and a press the engine's scrollers take, which
  `kit/scroll.ts` stops (`stopImmediatePropagation`: a bar's, a split's handle's), hid every press on it ("the page
  never got its pointerdown").
- `nagaCheck.mjs`: `naga`'s checker (`tools/lab/naga`, Rust) is built by cargo as the command runs, into
  `out/naga/target`: 36 s the first time, a cargo check of a few hundred ms after. A PC with no cargo is told so, never
  passed.
- `side.mjs`: a console error is the dev client's own only by its text (`[vite] ...`, `fromDevClient`): Vite's
  client wraps `console.error` to forward the page's console to the terminal, so every error in the page came from
  `/@vite/client`, and told by the file alone `perf --particles 10000` passed here with 260 of the engine's refused
  frames in it (183 counted on a lent PC). An exported tree's page (an A/B's other side) counts as booted only from the lab's page code as it is
  now (`pageStamp`, `isBooted`): it's copied into that tree as its page boots (`copyLabPage`), and a page `lab:serve`
  booted ahead before a measure was written ran it from the copy before (`lab seals --ab` threw on main's side
  alone). Its Vite server watches nothing (`watch: null`), so it's told to forget what it made of the old copy (`copyPageCode`, `moduleGraph.invalidateAll`): left, it served its first transform of a module copied over again, and main's side ran a measure as it was written edits before (`village --only blendedOrderSteady --ab` read 94 places there after a change to 112).
- `tracesService.mjs`: one service a process, shared by the commands that run beside each other (`lab check`'s sessions): `server/traces` keeps its settings, its token among them, in its module, so a second command's start took the token and the first's read back answered 401. It takes the lab's pages on any port, and closes once every holder has let it go.
