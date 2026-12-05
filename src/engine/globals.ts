// The frame's globals as the engine reads them (`Globals` in its common.wgsl): where each part begins, what's tuned
// by hand, the camera's projection, and the camera, sun, sky, fog and grade written for a frame.
import {
  Color, DirectionalLight, Fog, FogExp2, Mat3, Mat4, OrthoCamera, PerspectiveCamera, Texture, Vec3,
  WebGPUCoordinateSystem, World,
} from './api/index.ts';
import { tunable } from '../core/tuning';
import { holeNow } from '../core/seeThrough';

/** where the globals' parts begin, in floats (`Globals` in the engine's common.wgsl) */
export const GLOBALS = {
  viewProj: 0, camPos: 16, sunDir: 20, sunColor: 24, ambient: 28, hemiSky: 32, hemiGround: 36, fogColor: 40, misc: 44,
  shadowView: 48, points: 64, camRight: 320, camUp: 324, seeFocus: 328, seeHole: 332, grade: 336, shelter: 344,
  seeHall: 352, seeKinds: 360, floats: 1000,
  // (past what the page clears each frame: the lights' grid, the engine's own, and the arms' view)
  cells: 1000, armsView: 1004, lightCache: 1020, takers: 1032, cacheOwn: 1048, sight: 1084, openingsSize: 1100,
  openings: 1104, all: 1136,
};
/** the sun's shadow map, a side, where the game has no sun to say (`SHADOW_SIZE` in the engine's gpu.rs) */
const SHADOW_SIZE = 2048;
/** The sun's shadow map's side as the game's quality level has it (core/quality.ts sets the sun's own). */
export const shadowSizeOf = (sun: DirectionalLight | null): number => sun?.shadow.mapSize.x || SHADOW_SIZE;

/** Whether the frame last written is the barest level's (`Grade.bare`), for what's written apart from the frame's
 *  globals: the see-through kinds, the draws' flags. */
export const BARE = { level: false };

/** Whether a house's ghost is smooth, blended as a layer, at the level in use: `rust.houseSmooth`, and at the
 *  barest level a pattern of pixels (`rust.barePattern`). */
export const houseSmoothNow = (): boolean => TUNE.houseSmooth > 0 && !(BARE.level && TUNE.barePattern > 0);

/** What's tuned by hand against three's picture (`window.__rust.tune`). */
export const TUNE = tunable('rust', {
  exposure: 1.05,
  /** how strongly the sky is mirrored by smooth surfaces */
  environment: 1,
  /** the sky's light where three reads an environment map the engine doesn't have */
  skyFill: 0.35,
  shadows: 1,
  /** what a profile of the frame takes out in turns (perf/sceneParts.ts): the point lights and the lamps, the
   *  lamps' shadows, the bloom's passes */
  points: 1,
  /** the scene's own point lights in the frame's loop (a brazier, a fire, a portal: 0 leaves them out, a
   *  profile's), and the baked lamps' light near them, the loop's too (`lightCache.ts` `NEAR`) */
  ownPoints: 1,
  nearLamps: 1,
  lampShadows: 1,
  /** the village's still lamps baked into the engine's light cache (`lightCache.ts`; 0: every lamp whole in the
   *  frame's own loop, to compare) */
  lightCache: 1,
  /** the scene's own still lights baked with them (`lightCache.ts` `StillLight`; 0: whole in the frame's loop) */
  cacheOwn: 1,
  /** the volume read, with the lamps out, only within reach of the baked lights that are no lamp's (0: everywhere) */
  cacheWhere: 1,
  /** the baked lamps hidden by what stands still (0: their light through every wall, a profile's) */
  cacheShadows: 1,
  bloom: 1,
  /** the bloom's share of its level's on a dense screen (3 device pixels or more to a CSS one; 1: the level's own) */
  bloomDense: 0.5,
  /** what asks for it drawn at a share of the scene's pixels (0: with the scene, a profile's) */
  lowRes: 1,
  /** the scene's depth drawn ahead of its shading: what's opaque shaded once a pixel (0: in one pass) */
  depthFirst: 1,
  /** the scene's depth stored as its pass ends even where nothing reads it after, a frame drawn straight onto the
   *  screen (0: let go there, as the game draws: a GPU that draws by tiles writes none back to memory, 0.7 ms of
   *  the S25's 11.5 ms frame at Very low, S293-17EC; 1: a profile's part) */
  depthKept: 0,
  /** what's over the scene drawn: the edges, the outline, the labels, the panels (0: none, a profile's: each is
   *  a pass on the screen the GPU's clock doesn't see where the scene's pass ends the frame) */
  overDrawn: 1,
  /** the sun's shadow kept on the frames the game leaves it out of (0: drawn every frame, a profile's) */
  shadowTurns: 1,
  /** what's see-through drawn solid, with what's opaque, while its kind thins nothing (`Materials.solidNow`) */
  solidSee: 1,
  /** a thinned column blended (a kind with a reach) drawn under the layers in every view, its whole pixels' depth
   *  written first (Bulwark's `UNDER_LAYERS`; 0: from above alone, a far column's capital over a near shaft after a
   *  thinning: `lab village --only capitalAfterThinning --canary`) */
  columnsUnder: 1,
  /** a map whose picture has changed its size since it was handed over is handed over again (0: the canary of
   *  `lab rustcheck`'s map painted late) */
  mapsBySize: 1,
  /** a picture several textures share (a map's clones) handed to the engine once, its copy shared (0: each texture
   *  copies it, as before: a return's loading screen sent 132 MB of maps twice, `Maps.handed`) */
  mapsShared: 1,
  /** a material with a look of its own is asked its own maps every frame (0: as it's first met alone, the canary
   *  of `lab rustcheck`'s look whose map is painted late) */
  looksByMaps: 1,
  /** a material kept by its maps as each was last handed out, not by their ids alone (`Maps.handedAs`; 0: by ids, the
   *  canary of `lab rustcheck`'s map written again) */
  mapsAsHanded: 1,
  /** a look whose volume's version moved is described again (0: the fires' loop never handed over past its first
   *  frames, the canary of `lab village --only firesStillInFog`) */
  volumeStamp: 1,
  /** the engine's canvas at the screen's own pixels, the scene alone at its Resolution's share (0: the canvas at the
   *  scene's, the labels, the outline and the panels blurred with it: the canary of `lab rustcheck`'s
   *  `uiAtTheScreensPixels`) */
  screenCanvas: 1,
  /** what the camera stands inside (the ground, the sky) drawn after the rest of what's opaque (the engine's plan.rs) */
  nearFirst: 1,
  /** at the plain levels (`Grade.lite`: Low and Very low) the scene drawn by lit shaders made for them alone, what
   *  the other levels shade with compiled out of them (Bulwark's `set_plain_only`): the same frame, by a shorter
   *  shader (2: at every level, a check's canary; 0 the whole ones, a profile's part). The S25's profiles at Very low
   *  saved 1.4 to 2.7 ms a frame by it; a switch in play makes the other making's pipelines aside first (`plainSet.ts`) */
  plainShader: 1,
  /** the point lights' shine: 0 leaves it out at every level (a profile's), as the lite levels do (`Grade.lite`) */
  shine: 1,
  /** at the barest level (`Grade.bare`: Very low) the lit shading bare (Bulwark's `shelter_lit.z` 3: no roughness
   *  map, nothing mirrored, the sun's light plain, no shine of the baked lamps, nothing taken of the lamps by the
   *  movers' shadows, no metals): 1.4 ms of an S25's 12.2 ms frame in the yard (V4KT-522B). 0 a profile's part,
   *  which times it on a device. The village's paving, a metal by its number and lit by what it mirrored, was near
   *  black by day until the barest level took its metals as none; the square by day and the hall by night are
   *  within a hair of the plain level's now (`lab rust --village --boot verylow`, with `--tune rust.bareLit=0`) */
  bareLit: 1,
  /** at the barest level the scene drawn straight onto the screen (Bulwark's `set_lit_mode`, its direct.wgsl):
   *  the scene's pass into the canvas's sRGB view, each pixel tone mapped as it's shaded, with no frame of light
   *  kept and no grade's pass after it (0: into the frame of light, graded after, as the other levels).
   *  It leaves out what the grade reads the whole frame for: the eye's adaptation to a bright area, the grain, the
   *  blood round the screen's edges. The S25 drew the hall with every pixel a flat grey in 3.5 ms and with nothing
   *  drawn in 1.6 (3Y13-3DNP), where 100 frames a second on a throttled phone leaves 4.2 for the whole frame */
  direct: 1,
  /** whether the scene is drawn straight onto the screen is the page's to switch, made aside (`plainSet.ts`): the
   *  engine fits it only where the scene is the screen's size, and fitted at once as a Resolution or a level changed
   *  the scene's size, every pipeline of the other making compiled with its draws left out (from the owner, Very
   *  low at 25% to High at 100%: "plain white, then slowly showing things"; `lab levelswitch`: 2,828 draws left out
   *  over 242 frames). So it's asked for only where the scene will be the screen's size, and the size that would end
   *  it is held while the frame of light's making is made aside. 0: the engine fits it at once, its canary */
  directAside: 1,
  /** a frame drawn over a still scene (a paused game's UI changed: `core/stillFrame.ts`) lays a kept picture of
   *  the scene onto the screen where the scene is drawn straight onto it (Bulwark's gpu/kept.rs), in place of
   *  drawing the scene again: there's no frame of light to grade again there, and under the pause menu every change
   *  of the performance overlay's digits drew the whole village, a phone's 12 to 16 ms ("we have 16ms GPU when pause
   *  menu is open... should be like 1ms right? because frame is frozen"). 0 draws the scene again each time, as it
   *  was: `lab guidewalk --boot verylow --canary=redrawn` */
  keptOver: 1,
  /** at the barest level the ground's looks bare (looks/meadow.ts, looks/paving.ts: the sward's mask read where
   *  the pixel is, its edge unragged, the paving's stones unrepeated with no stains; 0: whole, a profile's part).
   *  Nine and seven lookups a pixel were 8.4 ms of the S25's 16.1 in the training yard (WTSY-GXR3) */
  bareGround: 1,
  /** at the barest level the scene's maps read plainly (Bulwark's `set_plain_maps`: the nearest of a map's levels,
   *  no reads along a slant; 0: as the other levels read them, a profile's part) */
  plainMaps: 1,
  /** at the barest level the houses' ghosts aren't layers: a wall or a roof over ground he sees is dropped whole,
   *  none of it left (a third left as a pattern of pixels was a screen of dark dots over the whole view under a
   *  roof), and a column is a pattern of its pixels (0: smooth, as layers, as the other levels draw them, a
   *  profile's part): the layers were 2.6 ms of the S25's 18.4 in the hall (H7ME-H1EV) */
  barePattern: 1,
  /** how far along its normal a surface is moved before the shadow map is read, world units */
  shadowBias: 0.06,
  /** a look to debug by: 1 how much of the sun reaches each pixel, 2 the normals, 3 a plain colour in place of
   *  the lit shading (a profile's: what the lighting costs), 4 no normal, roughness or glow map read (a profile's) */
  debug: 0,
  /** every opaque mesh casts the sun's shadow, not only those three is told to draw into its own map (the
   *  village's still things are in maps three keeps, which the engine doesn't have) */
  castAll: 1,
  /** the share of the sky's light under the shelter's roof everywhere alike (the hall of heroes' inside): 0.9 when
   *  it was all the sky the hall had (set against WebGL's frame), a fifth now its windows light it (`openingSky`), so
   *  they read against the rest ("windows are not real windows, they dont let light through") */
  shelterSky: 0.2,
  /** how strongly the sky lights the shelter's inside through its openings (the hall's windows), against the open sky
   *  through as much of a point's view (0: none). Over 1 as the sky low over the horizon is brighter than the sky's
   *  mean the game's hemisphere gives, and so the room by day reads lit from its windows (at 1 they brightened 4% of
   *  the hall's frame; at 12, 42% by day and 16% by the moon: `lab village --only windowsLightTheHall`) */
  openingSky: 12,
  /** ms a frame spent handing over what isn't shown yet (`prepareAhead`), under the loading screen and after it
   *  (0: nothing ahead, each place handed over as it's first shown) */
  aheadLoading: 30,
  ahead: 2,
  /** only what moved has its matrices made again, only a material that changed is described again (0: every
   *  object's and every material's each frame, to compare) */
  still: 1,
  /** what the game says stands still is kept by the engine: handed over once, no walk of it and no record written
   *  a frame (`kept.ts`, Bulwark's kept.rs; 0: walked each frame, as it was, to compare) */
  kept: 1,
  /** what a doorway hides is left out of the frame, as the game left it out of three's (`cullForEngine` in
   *  world/doorways.ts; 0: everything walked, to compare) */
  doorways: 1,
  /** whether a thing's layers that blend (`oneLayer` in core/seeThrough.ts: the hall's roof alone) are drawn the
   *  nearest alone at each pixel (Bulwark's `ONE_LAYER`), keeping what its three layers kept together; off, each
   *  is shaded and blended over the last. On: since a roof stands whole where it hides what he can't see, the
   *  hall's from the terrace with the camera over it was three blended layers over a screen, 11.3 ms of a phone's
   *  24.8 ms frame (VCE0-7NZK) and 3.2 ms here at 2880 by 1800 at 2, 1.0 so; and each blended, its beams and deck
   *  showed through its slabs as a tangle. The cottages' roofs aren't marked: one layer loses their gables */
  oneLayer: 1,
  /** whether what's thinned to nothing whole (a roof seen from over it, `SeeKinds.gone`) is left out of the
   *  frame's draws, kept for its shadow; off, drawn and every pixel of it dropped, as it was */
  goneWhole: 1,
  /** whether a roof over the room he stands in (or the camera, or that he sees into), opened whole, is left out of
   *  the frame's draws, kept for its shadow (`SeeKinds.roofOpen`); off, its layers drawn in two rounds and every
   *  pixel of them dropped, as it was: the hall from above at Very low as the phone, the layers 11.3 ms of a 21.6
   *  ms frame on the lent 4080 (`lab rust --village --at=-1.6,-22.3 --level verylow --screen 832x384@9.19
   *  --parts`), and the S25's GPU 41 ms a frame in the hall against 14 outside */
  roofGone: 1,
  /** the houses' rule (Bulwark's `cover_kept`, its `lab houses`): from above, a house's wall, roof or gable is
   *  dropped whole where it hides ground he sees, and stands whole everywhere else, by his sight alone, however
   *  many of them lie along the line (0: each thinned by the game's own shares, as it was, a check's canary).
   *  From play: "he needs to see the ground, so we thin"; "he only sees the ground he sees, so if the wall hides
   *  anything extra, we dont thin it"; "we should thin enough regardless of how many walls between camera and
   *  ground" */
  houseRule: 1,
  /** the share of a house's part left where the rule opens it, as a fine pattern of its pixels: near a third (at an
   *  eighth its shape didn't read: the porch gone, its columns holding up nothing), the same
   *  pixels of every part along a line, so three layers leave what one does. With none left the building was gone
   *  from over ground he saw, from play: "the building geometry should not completely disappear, it should be
   *  possible to tell what the original building looked like" */
  houseLeft: 0.3125,
  /** whether a wall of a room he sees into from outside opens over that room's floor alone, as from in it (0: by
   *  the floor its terrace gives it, a check's canary: stood at the hall's door its side walls opened on the terrace
   *  past them he saw out of their windows, from play "can see grass in top right corner") */
  wallsSeenIn: 1,
  /** the share of a column left where the rule opens it (a thing that stands as one, its foot always whole): more
   *  than a roof's, as it is slim and hides little. Left a third, the portico's four seen along their row were
   *  faint streaks over the paving, from play: "how many columns do you see ? I see one" */
  columnLeft: 0.625,
  /** whether a column that stands between the camera and him is a ghost from foot to top, all of it alike (0: by
   *  its hole round him, a ball, a check's canary: its shaft cut through and its capital left in the air) */
  columnsWhole: 1,
  /** whether a door's leaves stay as a ghost where their wall is gone whole (0: gone with it, a check's canary:
   *  nothing showed what kept him out of where they stand) */
  leavesStay: 1,
  /** whether what the rule leaves of a house's part is a smooth ghost, blended, the nearest of its layers alone
   *  drawn (0: a fine pattern of its pixels dropped, drawn opaque; from play, "whats the deal with dots? we didn't
   *  have them before... like perforated texture") */
  houseSmooth: 1,
  /** a harness's: every part of a house drawn whole, nothing of it thinned by the rule or by the game's shares
   *  (`lab houserule`'s frame to set the played one against) */
  housesWhole: 0,
  /** the hole that keeps the hero in sight under what hides him (0: none dropped) */
  see: 1,
  /** a counted draw (the meadow's blades) in the depth drawn first too: shaded once a pixel, placed twice (a
   *  profile's, for the device to say which costs less) */
  fieldsFirst: 0,
  /** a skinned mesh (a foe, a hero) in the depth drawn first too: shaded once a pixel, whatever lies over it, its
   *  vertices skinned twice (Bulwark's `set_skinned_first`) */
  skinnedFirst: 0,
  /** a counted draw's instances (the meadow's blades) placed once a frame by a pass ahead of the draw, only those
   *  kept drawn (Bulwark's gpu/placed.rs; 0: placed at every vertex of every pass, as they were, to compare) */
  fieldsPlaced: 1,
  /** three's canvas over the engine's cleared by the first draw of a frame's overlays as its pass begins (0: by
   *  a pass of its own before them, as it was: each draw after it reads the whole canvas back) */
  overCleared: 1,
  /** the village's fog over what the hero can't see: how strongly the engine mixes it in (0: none, to compare). 0.7
   *  (#755, from play: "Reduce the intensity of the grey effect (top down view) to make it less harsh"): at its whole
   *  the village past a wall went grey-blue and dark; at 0.7 what he can't see keeps its light and a third of its
   *  colour, still plainly fogged */
  sightFog: 0.7,
  /** how far off a face turned to the hero the fog reads its place (m; 0: on the face, as the game's own pass
   *  reads it: the wall he stands against greys further along it) */
  sightOffFace: 0.6,
  /** the meadow's blades lit plainly below High (their lights' diffuse alone, the sun's shadow read once; 0: lit
   *  as every surface is, to compare) */
  grassPlain: 1,
  /** the share of its light a near blade keeps below High, drawn whole where High draws a tuft of thin blades
   *  (`grassTufts` in data/quality.ts): a whole blade hides more of the dark sward under it than a tuft's, and
   *  the meadow over the shoulder by day was a third brighter than High's at every other level (#1122: a level
   *  never changes how bright the scene is, `lab light --biomes village --levels high,medium`) */
  grassUntufted: 0.7,
  /** the meadow's blades shaded (0: placed and none shaded, a profile's: what placing them costs alone) */
  grassShaded: 1,
  /** the scene's meshes drawn (0: none, a profile's: the frame's floor, its target cleared, graded and shown) */
  scene: 1,
});

const scratchMatrix = new Mat4(), viewProj = new Mat4(), projection = new Mat4();
const v3 = new Vec3(), target3 = new Vec3();

/**
 * A camera's projection with clip depth from 0 to 1, whatever convention three keeps its own in: the camera's own
 * matrix, its depth brought to 0..1 where three has it from -1 to 1. Worked out afresh from its field of view and
 * aspect, it left out what the game sets on the camera beside them (a view offset: the hero selection screen
 * draws the hall to one side of its panel), and the engine's heroes stood a hero's width off the outline three
 * draws round the one in focus (from play: "bug with outline from before, still there").
 */
export function projectionOf(camera: PerspectiveCamera | OrthoCamera, out: Mat4):
  Mat4 {
  out.copy(camera.projectionMatrix);
  if (camera.coordinateSystem === WebGPUCoordinateSystem) return out;
  // (z from -w..w to 0..w: half of z and w's rows added)
  const e = out.elements;
  for (let column = 0; column < 4; column++) e[column * 4 + 2] = (e[column * 4 + 2] + e[column * 4 + 3]) / 2;
  return out;
}

/** The game's grade as the engine's passes after the scene read it (`fs_grade` in the engine's post.wgsl). */
export interface Grade {
  /** the light the small and the large areas adapt to */
  small: number; large: number;
  /** the highlights' room over their knee */
  cap: number;
  vignette: number;
  /** a blow taken, and how low the health is (0 to 1 each) */
  hurt: number; low: number;
  /** the scene's MSAA samples the quality level asks for on this screen (core/renderer.ts `sceneSamples`) */
  samples?: number;
  /** the camera the hero's arms are drawn through while he's seen through his eyes (core/renderer.ts
   *  `drawArms`: narrower than the world's), none while the world's draws them */
  arms?: PerspectiveCamera | null;
  /** whether this frame leaves the sun's shadow as it was last drawn (the game draws it in turns:
   *  core/renderer.ts `sunShadowInTurns`) */
  shadowHeld?: boolean;
  /** the share of the scene's pixels each way the bloom draws at (the level's `bloomShare`: 0 none at all) */
  bloomShare?: number;
  /** photo mode's look over the frame (core/photoLook.ts): its exposure, contrast, saturation, colour filter (the
   *  shadows' and the highlights' matrices and how much of them), focus blur and band, and its bloom against
   *  the game's own */
  look?: {
    on: boolean; exposure: number; contrast: number; saturation: number;
    filterLo: Mat3; filterHi: Mat3; filterMix: number;
    blur: number; focusY: number; focusBand: number; bloom: number;
  };
  /** the blood round the screen's edges at low health (core/bloodEdges.ts): its mask, and how far it has come */
  edges?: { mask: Texture | null; reach: number };
  /** HDR on a canvas in extended range (core/hdr.ts): the paper white, the peak (shares of the screen's white for
   *  SDR content) and the knee under which the frame shows as on an SDR screen; none: the SDR frame */
  hdr?: { paper: number; peak: number; knee: number } | null;
  /** a level of plain lit shading (the game's `plainLit`: Low and Very low) */
  lite?: boolean;
  /** the barest level (the game's `bareLit`: Very low) */
  bare?: boolean;
  /** the least a still thing is across to cast the sun's shadow at this level (m: the game's `minCasterRadius`) */
  casterLeast?: number;
}
export const PLAIN_GRADE: Grade = { small: 1e4, large: 1e4, cap: 1, vignette: 1.05, hurt: 0, low: 0 };

/** What of a frame's lights its globals are written from: how many point lights it has, and its sun. */
export interface Lit {
  points: number;
  sun: DirectionalLight | null;
}

/**
 * The frame's camera, sun and its shadow's view, the sky's fill, the hero's hole, the fog and the grade written to
 * `g` (the lights' own floats and the kinds of see-through are written before it: `lights.ts`, `seeKinds.ts`).
 * Returns the colour the frame is cleared to.
 */
export function writeGlobals(g: Float32Array, scene: World, camera: PerspectiveCamera, time: number,
  lit: Lit, grade: Grade): [number, number, number] {
  viewProj.multiplyMatrices(projectionOf(camera, projection), camera.matrixWorldInverse).toArray(g, GLOBALS.viewProj);
  v3.setFromMatrixPosition(camera.matrixWorld).toArray(g, GLOBALS.camPos);
  g[GLOBALS.camPos + 3] = time;
  g[GLOBALS.sunDir + 3] = lit.points;
  g[GLOBALS.sunColor + 3] = TUNE.exposure;
  // (three lights a surface by an environment map too; the engine has the sky's two halves alone)
  g[GLOBALS.hemiSky] += TUNE.skyFill * (scene.environmentIntensity ?? 1) * (scene.environment ? 1 : 0);
  g[GLOBALS.hemiSky + 1] += TUNE.skyFill * (scene.environmentIntensity ?? 1) * (scene.environment ? 1 : 0);
  g[GLOBALS.hemiSky + 2] += TUNE.skyFill * (scene.environmentIntensity ?? 1) * (scene.environment ? 1 : 0);
  g[GLOBALS.misc] = 1 / shadowSizeOf(lit.sun);
  g[GLOBALS.misc + 1] = TUNE.shadowBias;
  g[GLOBALS.misc + 2] = TUNE.environment;
  g[GLOBALS.misc + 3] = TUNE.debug;
  g[GLOBALS.fogColor + 3] = 0;
  const e = camera.matrixWorld.elements;
  g[GLOBALS.camRight] = e[0]; g[GLOBALS.camRight + 1] = e[1]; g[GLOBALS.camRight + 2] = e[2];
  g[GLOBALS.camUp] = e[4]; g[GLOBALS.camUp + 1] = e[5]; g[GLOBALS.camUp + 2] = e[6];
  const hole = holeNow();
  hole.focus.toArray(g, GLOBALS.seeFocus);
  g[GLOBALS.seeFocus + 3] = hole.minY;
  hole.k.toArray(g, GLOBALS.seeHole);
  if (!TUNE.see) g[GLOBALS.seeHole + 2] = 0;
  const sun = lit.sun;
  if (sun) {
    v3.setFromMatrixPosition(sun.matrixWorld).sub(target3.setFromMatrixPosition(sun.target.matrixWorld)).normalize();
    v3.toArray(g, GLOBALS.sunDir);
    g[GLOBALS.sunColor] = sun.color.r * sun.intensity; g[GLOBALS.sunColor + 1] = sun.color.g * sun.intensity;
    g[GLOBALS.sunColor + 2] = sun.color.b * sun.intensity;
    if (sun.castShadow && TUNE.shadows) {
      const shadowCamera = sun.shadow.camera;
      // (its projection made from its box as the game has it now: three makes it in its own shadow pass, which
      // the engine never runs, and it stood as three's default, 5 m either way: the village at noon had no
      // shadow but at its very middle)
      shadowCamera.updateProjectionMatrix();
      sun.shadow.updateMatrices(sun);
      scratchMatrix.multiplyMatrices(projectionOf(shadowCamera, projection), shadowCamera.matrixWorldInverse)
        .toArray(g, GLOBALS.shadowView);
      g[GLOBALS.fogColor + 3] = 1;
    }
  }
  const fog = scene.fog as (Fog & FogExp2) | null;
  const background = scene.background as Color | null;
  let clear: Color | null = background?.isColor ? background : null;
  if (fog) {
    g[GLOBALS.ambient + 3] = fog.isFogExp2 ? 2 : 1;
    g[GLOBALS.hemiSky + 3] = fog.isFogExp2 ? fog.density : fog.near;
    g[GLOBALS.hemiGround + 3] = fog.isFogExp2 ? 0 : fog.far;
    fog.color.toArray(g, GLOBALS.fogColor);
    clear ??= fog.color;
  }
  if (grade.arms) {
    scratchMatrix.multiplyMatrices(projectionOf(grade.arms, projection), grade.arms.matrixWorldInverse)
      .toArray(g, GLOBALS.armsView);
  }
  // (2: a plain level, its point lights' diffuse alone, no surface map read, the sun's shadow in one read, as
  // the game's `plainLit`; 1: the lights' shine alone left out, a profile's)
  // (3: the barest level, a plain one with less still: Bulwark's lit/main.wgsl `bare`)
  BARE.level = !!grade.bare;
  // (and a quarter more for the barest level's ground, which the ground's looks read as the number's fraction)
  const bareGround = grade.bare && TUNE.bareGround > 0 ? 0.25 : 0;
  g[GLOBALS.shelter + 6] = grade.lite ? (grade.bare && TUNE.bareLit > 0 ? 3 : 2) + bareGround : !TUNE.shine ? 1 : 0;
  g[GLOBALS.shelter + 7] = TUNE.nearFirst;
  g[GLOBALS.grade] = grade.small; g[GLOBALS.grade + 1] = grade.large; g[GLOBALS.grade + 2] = grade.cap;
  g[GLOBALS.grade + 3] = grade.vignette; g[GLOBALS.grade + 4] = grade.hurt; g[GLOBALS.grade + 5] = grade.low;
  g[GLOBALS.grade + 6] = time % 1000; g[GLOBALS.grade + 7] = TUNE.exposure;
  return clear ? [clear.r, clear.g, clear.b] : [0, 0, 0];
}
