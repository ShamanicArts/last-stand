// The game's frames: each drawn as the browser asks for one (vsync, for every player), or, for a harness measuring a
// frame's real cost alone (`?vsync=0`), uncapped, drawn again as soon as the last one is done. Uncapped, the screen still shows its own rate (the browser shows the newest frame at each of
// its refreshes and drops the rest), but a frame's cost is what it costs: synced to a 60 Hz screen, the GPU's time a
// frame read 14 ms where it was 7, the rest waiting for the screen to take the frame, and a faster build looked the
// same as a slower one once both reached the screen's rate (from play, "running on 60 FPS bumps GPU frame to double").
// Players had a setting for it (the pause menu's Vsync, the cookie `last-stand-vsync`), taken out: Off read more
// frames a second but played slower and sluggish (from the owner: "players report that off shows higher FPS, but plays
// slower/sluggish"), its frames shown at the screen's refreshes with no pace to them (`pacedStep` paces synced frames
// alone). A cookie left from it is never read. A hidden tab always waits for the browser, uncapped or not (nothing it
// draws is seen).
// Uncapped, a frame waits until the GPU has done all but the last frame sent (`AHEAD`, by a fence in each frame's
// commands): begun as soon as the last one's commands were sent, a GPU-bound game queued 4 or 5 frames ahead of the
// GPU, and a press waited behind all of them, 152 ms from the key to the GPU done with the frame that read it, where
// synced it was 34 (from play: "Vsync off raises FPS but makes the game feel laggy"; `npm run stalls -- --scenario
// latency --url "this?vsync=1,this?vsync=0" --window 2560x1440 --scale 2`); WebGPU's, 29 ms without the fence, 16
// with it. Where the CPU is the slower side no frame waits (its CPU slowed 4 times, none of some 600 a round), and
// the lag and the frames a second are a fence-less loop's (`?ahead=99`). `?ahead=N` lets frames run N ahead, and
// `?frameWaits` counts the frames that waited, for a harness (`window.__frameWaits`, read by stalls' `latency`).
// Synced, a frame the browser offers while the GPU has more than `AHEAD` frames still to do is let go, the next one
// drawn in its place: a phone's GPU slower than its screen (15 ms a frame at 127 Hz) had 2.5 to 2.8 of the game's
// frames queued as each began, and a finger's drag waited behind them, 6 ms from the move to its frame rising to 32
// (from play: "scrolling via tap and drag seems a little sluggish"; trace E9JN-XA28). A frame let go loses none of
// the GPU's: one is still queued behind the one it's drawing. A fence never answered (a device lost) holds no frame
// past `FENCE_MOST_MS`.
/** frames drawn uncapped, for a harness alone (`?vsync=0`: stalls' `latency`) */
const uncapped = new URLSearchParams(location.search).get('vsync') === '0';

/** Whether frames are drawn uncapped (`?vsync=0`). */
export const framesUncapped = (): boolean => uncapped;

/** A frame's GPU work marked as it's sent: made after a frame's commands, it says whether the GPU is done with them. */
export type FrameFence = () => () => boolean;
let fenceOf: FrameFence | null = null;
/** A frame sent: whether the GPU is done with it, and when it was sent (ms). */
interface Sent {
  done: () => boolean;
  at: number;
}
/** the frames sent that the GPU may not be done with yet, the oldest first */
const inFlight: Sent[] = [];
/** how many frames sent a frame may begin ahead of the GPU's done with (one: the CPU's next frame overlaps the
 *  GPU's last), uncapped or synced */
const AHEAD = Number(new URLSearchParams(location.search).get('ahead') ?? 1);
/** the uncapped frames run and those that waited for the GPU, and how long they waited (ms), for a harness to read
 *  (`?frameWaits`: `window.__frameWaits`, `npm run stalls -- --read`) */
const waits = { frames: 0, waited: 0, ms: 0 };
if (new URLSearchParams(location.search).has('frameWaits')) {
  (window as unknown as { __frameWaits: typeof waits }).__frameWaits = waits;
}
/** when the frame waiting began (ms), or -1 while none is */
let waitingSince = -1;
/** how long a frame sent may hold the next before it's taken as done (ms): a fence never answered holds none */
const FENCE_MOST_MS = 250;

/** The frames the GPU is done with (or that waited past `FENCE_MOST_MS`) let go; whether more than `AHEAD` are
 *  left. */
function gpuBehind(now: number): boolean {
  while (inFlight.length && (inFlight[0].done() || now - inFlight[0].at > FENCE_MOST_MS)) inFlight.shift();
  return inFlight.length > AHEAD;
}

/** A frame that waited for the GPU counted (`?frameWaits`), as it's run or let go. */
function counted(now: number, waited: boolean): void {
  if (waited) {
    if (waitingSince < 0) waitingSince = now;
    return;
  }
  waits.frames++;
  if (waitingSince >= 0) {
    waits.waited++;
    waits.ms += now - waitingSince;
    waitingSince = -1;
  }
}

/** Marks each uncapped frame's GPU work with `fence` (the renderer's), so frames never queue ahead of the GPU. */
export function setFrameFence(fence: FrameFence): void {
  fenceOf = fence;
}

/** A WebGL 2 context's fence: done once its sync object is signalled (the status a task later at the soonest). */
export function glFence(gl: WebGL2RenderingContext): FrameFence {
  return () => {
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    let done = !sync;
    return () => {
      if (done || !sync) return true;
      done = gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.SIGNALED;
      if (done) gl.deleteSync(sync);
      return done;
    };
  };
}

/** A WebGPU device's fence: done once the work submitted before it is (`onSubmittedWorkDone`). */
export function gpuFence(queue: { onSubmittedWorkDone(): Promise<unknown> }): FrameFence {
  return () => {
    let done = false;
    void queue.onSubmittedWorkDone().then(() => { done = true; });
    return () => done;
  };
}

/** a channel a frame posts itself to, to run again as soon as the browser has handled what's waiting (a timeout is
 *  held to 4 ms once nested; a message isn't) */
const channel = new MessageChannel();
let step: ((timestamp: number) => void) | null = null;

/** The next frame asked for, as the setting and the tab's visibility have it. */
function next(): void {
  // (held, it asks the browser's frames: uncapped, its messages spun a core and the profiler's frames waited behind)
  if (uncapped && !held && !document.hidden) channel.port1.postMessage(null);
  else requestAnimationFrame(run);
}

/** whether the game's frames are held (the profiler draws its own meanwhile, perf/profiler.ts) */
let held = false;

/** Holds the game's frames (none updated or drawn) while `on`, as the profiler draws frames of its own. */
export function holdFrames(on: boolean): void {
  held = on;
}

/** whether synced frames are run whatever the GPU has left to do (a harness's fixed clock: `holdFrameFence`) */
let fenceHeld = false;

/** Runs every synced frame offered while `on`, the GPU behind or not: the lab runs the game's frames on a clock of
 *  its own, in tasks that never let the GPU's answers in, and a frame let go would be a frame its measures lose. */
export function holdFrameFence(on: boolean): void {
  fenceHeld = on;
  if (on && !uncapped) inFlight.length = 0;
}

// (a dev build hands it to a harness on the page as `__holdFrameFence`, as framePace.ts its `__holdFramePace`)
if (typeof window !== 'undefined' && import.meta.env?.DEV) {
  (window as unknown as { __holdFrameFence: typeof holdFrameFence }).__holdFrameFence = holdFrameFence;
}

function run(timestamp: number): void {
  next();
  if (held) return;
  const fenced = !!fenceOf && (uncapped || !fenceHeld);
  // (synced: the browser's frame let go while the GPU is behind, so the next one reads the input later)
  if (!uncapped && fenced) {
    const now = performance.now();
    const behind = gpuBehind(now);
    counted(now, behind);
    if (behind) return;
  }
  step?.(timestamp);
  if (fenced && fenceOf) inFlight.push({ done: fenceOf(), at: performance.now() });
}

// (uncapped: the frame waits, asking again a message later, while the GPU has more than `AHEAD` frames to do)
channel.port2.onmessage = () => {
  const now = performance.now();
  if (uncapped && !document.hidden && gpuBehind(now)) {
    counted(now, true);
    channel.port1.postMessage(null);
    return;
  }
  counted(now, false);
  run(now);
};

/** Runs `frame` every frame from now on, with the frame's time (ms, on `performance.now`'s clock). */
export function runFrames(frame: (timestamp: number) => void): void {
  step = frame;
  requestAnimationFrame(run);
}
