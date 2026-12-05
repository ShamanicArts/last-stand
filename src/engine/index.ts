// The Rust engine: Bulwark, our own WebGPU renderer in Rust and WebAssembly (`pkg/`, built from the private
// repository VictorZakharov/bulwark), draws the game's frame on the page's one canvas, the world's labels and the
// outline with it (three's renderer is gone from the game: VictorZakharov/last-stand#973). Where the browser has no
// WebGPU, or the engine doesn't start, the loading screen says so (no other renderer).
import type { PerspectiveCamera, World } from './api/index.ts';
import { Bridge, TUNE, type Grade } from './bridge';
import { perfClock } from '../core/perfClock';
import { cullForEngine } from '../world/doorways';
import { farHandOver } from '../entities/models/farDetail';
import { rustCallsReady } from './rustCalls';
import { AHEAD, PIPELINES, pipelinesAside } from './pipelinesAside';
import { deviceSaid, fault, keepWhatsSaid, watchFrame } from './said';

/** the frames drawn since the loading screen left */
let loadedFrames = 0;

/** How the trial went, for the lab and the console (`window.__rust`). */
export const RUST = {
  bridge: null as Bridge | null,
  tune: TUNE,
  /** the boot's parts, ms: the module fetched and compiled, the device and pipelines made, the first frame (every
   *  geometry, map and material handed over) */
  boot: { wasmMs: 0, deviceMs: 0, firstFrameMs: 0 },
  frames: 0,
  /** whether the loading screen has left (set by ui/perfHud.ts, which knows: this module can't import the page's
   *  UI, a cycle through the renderer): under it a frame may take long, handing the places over ahead */
  loaded: false,
  /** the last frame's render, whoever drew it (core/renderer.ts `render`), ms */
  renderMs: 0,
  failed: '',
  /** the scene's pipelines: asked for, and still compiling aside (`pipelinesAside.ts`) */
  pipelines: PIPELINES,
  /** the engine's device as it was made, for a report */
  device: deviceSaid,
  /** the next frame is written down as a tape, its maps no larger than this a side (0: none asked); and the tape */
  captureNext: 0,
  tape: null as Blob | null,
};

let canvas: HTMLCanvasElement | null = null;
/** the game's screen as `drawRust` is handed it (`core/screen.ts`): nothing reads it since three's hooks went (a
 *  look's `onBeforeRender` is handed its mesh alone), kept till its callers are */
export interface LookHost { getRenderTarget(): { height: number } | null }
/** The engine's canvas, none before it has started (engine/overlay.ts sizes the labels by it). */
/** The scene's size the engine draws at, its pixels (the canvas is the screen's). */
export const rustSceneSize = (): { width: number; height: number } => ({ ...sceneAt });
export const engineCanvas = (): HTMLCanvasElement | null => canvas;

type Size = { width: number; height: number };
/** the engine told the canvas's size and the scene's, together */
let resizeBoth: ((screen: Size, scene: Size) => void) | null = null;
/** the scene's size the engine was last told */
const sceneAt = { width: 0, height: 0 };

/** The screen's own pixels, which the canvas has whatever share of them the scene is drawn at. */
function screenPixels(): { width: number; height: number } {
  const ratio = window.devicePixelRatio || 1;
  return {
    width: Math.max(1, Math.floor(window.innerWidth * ratio)),
    height: Math.max(1, Math.floor(window.innerHeight * ratio)),
  };
}

/**
 * The scene's MSAA samples told to the engine as the game sets them (core/renderer.ts `fitSamples`), ahead of its
 * first frame: told by that frame, the engine had made every pipeline the loading bars asked for at its own 4
 * samples, and made them all again at the level's as the lobby showed, each compiled aside with nothing waiting
 * for it and its draws left out meanwhile: on a phone the village's ground was missing as it loaded, the pale
 * sky's colour in its place (from play: "when village loads, the ground is white").
 */
export function rustSamples(samples: number): void {
  samplesWanted = samples;
  RUST.bridge?.levels.samplesAhead(samples);
}
/** the samples the game last asked for, for an engine not made yet */
let samplesWanted: number | null = null;

/** Whether the level is a plain one (`plainLit`), told to the engine as the game sets it, ahead of its first frame as
 *  the samples are: a boot at Very low made the whole lit shaders' pipelines at the warm-ups and every one again for
 *  the plain levels' as the lobby showed (`plainSet.ts`). */
export function rustPlain(lite: boolean, bare = false): void {
  liteWanted = { lite, bare };
  RUST.bridge?.levels.plainAhead(lite, bare);
}
/** whether the level the game last asked for is a plain one, and the barest, for an engine not made yet */
let liteWanted: { lite: boolean; bare: boolean } | null = null;

/** the engine once made, for what draws on a canvas of its own with its device (the logo's wind) */
let engineMade: import('./pkg/bulwark').Engine | null = null;
/** whether the wind's pipelines were asked for before the engine was made */
let windWanted = false;

/** The logo's wind's pipelines made (Bulwark's wind.rs), now or as the engine is made: early in a boot, so they've
 *  compiled by the time a logo blows (ui/logoWind.ts). */
export function prepareWindOnEngine(): void {
  if (engineMade) engineMade.prepare_wind();
  else windWanted = true;
}

/** A logo's wind drawn onto `canvas` by the engine's device, its points `places` (two floats each), `colors` and
 *  `randoms` (four bytes each); none before the engine is made, or where the canvas can't be drawn on. */
export function windFieldOn(canvas: HTMLCanvasElement, places: Float32Array, colors: Uint8Array,
  randoms: Uint8Array): import('./pkg/bulwark').WindField | null {
  if (!engineMade) return null;
  try {
    return engineMade.wind_field(canvas, places, colors, randoms);
  } catch (error) {
    fault('the wind\'s canvas could not be drawn on', String(error));
    return null;
  }
}

/** whether the engine's lit shaders are being switched to the other making, the frames still drawn by the one before
 *  (Auto judges none of them: `main.ts`) */
export const rustSwitching = (): boolean => RUST.bridge?.levels.plainSwitching ?? false;

/** The engine made on the page's canvas, added to `container`: the canvas the game's input takes (core/screen.ts),
 *  and whether it was made in extended range (HDR), as `hdr` asks where the browser can. A failure throws: nothing
 *  else draws the game. */
export async function bootRust(container: HTMLElement, hdr: boolean): Promise<{ canvas: HTMLCanvasElement;
  hdr: boolean }> {
  try {
    const began = performance.now();
    const module = await import('./pkg/bulwark');
    const { default: init, Engine } = module;
    const wasm = await init();
    rustCallsReady(module, wasm.memory);
    const loaded = performance.now();
    canvas = document.createElement('canvas');
    canvas.id = 'rust-canvas';
    const screen = screenPixels();
    canvas.width = screen.width;
    canvas.height = screen.height;
    // (its pixels are the screen's: the scene is drawn at a level's share of them and graded up onto it, and the
    // labels, the outline and the panels drawn over it at the screen's own)
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none';
    container.appendChild(canvas);
    const made = canvas;
    keepWhatsSaid();
    const engine = await pipelinesAside(() => Engine.create(made, hdr));
    const bridge = new Bridge(engine, wasm);
    RUST.bridge = bridge;
    engineMade = engine;
    if (windWanted) engine.prepare_wind();
    if (samplesWanted !== null) bridge.levels.samplesAhead(samplesWanted);
    if (liteWanted !== null) bridge.levels.plainAhead(liteWanted.lite, liteWanted.bare);
    AHEAD.prepare = (objects) => bridge.ahead.prepare(objects);
    farHandOver.prepare = AHEAD.prepare;
    AHEAD.handOver = (objects) => bridge.ahead.handOver(objects);
    AHEAD.bakeLamps = (casters, lamps, place) => bridge.bakeLamps(casters, lamps, place);
    AHEAD.baking = () => engine.baking();
    resizeBoth = (screen, scene) => engine.resize_both(screen.width, screen.height, scene.width, scene.height);
    RUST.boot.wasmMs = loaded - began;
    RUST.boot.deviceMs = performance.now() - loaded;
    (window as unknown as { __rust: typeof RUST }).__rust = RUST;
    return { canvas: made, hdr: engine.hdr() };
  } catch (error) {
    RUST.failed = String(error);
    fault('the engine did not start', String(error));
    canvas?.remove();
    canvas = null;
    // (nothing else draws the game: the boot fails here, and the loading screen says why)
    throw new Error(`the engine did not start: ${String(error)}`);
  }
}

/**
 * The engine's frame as a canvas of `width` by `height` (the screen's pixels, which a picture's taker measures by):
 * for a picture taken in the frame's own task, while the engine's canvas still holds it (a photo, a bug report's
 * shot), the world's labels in it. Null if the engine isn't drawing.
 */
export function rustFrame(width: number, height: number): HTMLCanvasElement | null {
  if (!RUST.bridge || !canvas) return null;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const context = out.getContext('2d');
  if (!context) return null;
  context.drawImage(canvas, 0, 0, out.width, out.height);
  return out;
}

/** The last frame's scene kept and only what's over it drawn again (the grade, the outline, the labels, the
 *  panels): a paused frame whose camera and grade are the last one's and whose UI changed (`core/stillFrame.ts`). */
export function drawRustOver(): void {
  const bridge = RUST.bridge;
  if (!bridge) throw new Error('drawRustOver: the engine has not started');
  bridge.handle.keep_over(TUNE.keptOver > 0);
  bridge.handle.render_over();
  bridge.overDrawn();
}

/** Fit the canvas and scene targets before choosing which pipelines to warm or draw with. */
export function fitRustTargets(width: number, height: number): void {
  if (!canvas) return;
  const screen = TUNE.screenCanvas ? screenPixels() : { width, height };
  // (a size that would end drawing straight onto the screen held till the frame of light's making is made aside)
  ({ width, height } = RUST.bridge?.levels.sceneSize({ width, height }, screen, sceneAt) ?? { width, height });
  const canvasFits = canvas.width === screen.width && canvas.height === screen.height;
  if (canvasFits && sceneAt.width === width && sceneAt.height === height) return;
  if (!canvasFits) {
    canvas.width = screen.width;
    canvas.height = screen.height;
  }
  sceneAt.width = width;
  sceneAt.height = height;
  // (both in one call: told one after the other, a canvas and a scene that change together stood apart between the
  // two, and the engine asked for the other way of drawing's pipelines for a size no frame was drawn at)
  resizeBoth?.(screen, sceneAt);
}

/** Draw the scene at `width` by `height` pixels and present it on the full-size canvas. */
export function drawRust(scene: World, camera: PerspectiveCamera, time: number, width: number, height: number,
  renderer: LookHost, grade?: Grade): void {
  const bridge = RUST.bridge;
  if (!bridge || !canvas) throw new Error('drawRust: the engine has not started');
  fitRustTargets(width, height);
  const began = perfClock.now();
  // (the doorways' cull, which leaves nothing between its two halves: `world/doorways.ts`)
  const shown = TUNE.doorways ? cullForEngine(camera) : null;
  if (RUST.captureNext) {
    RUST.tape = bridge.capture(width, height, RUST.captureNext, scene, camera, time, renderer, grade);
    RUST.captureNext = 0;
  } else {
    bridge.draw(scene, camera, time, renderer, grade);
    const budget = RUST.loaded ? TUNE.ahead : TUNE.aheadLoading;
    if (budget > 0) bridge.ahead.walk(scene, budget);
  }
  shown?.();
  if (RUST.frames++ === 0) RUST.boot.firstFrameMs = perfClock.now() - began;
  // (the frame itself checked for black a few times after the load: `said.ts`)
  if (RUST.loaded) watchFrame(canvas, ++loadedFrames);
}
