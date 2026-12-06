// How much of the screen the scene is drawn at (src/core/sceneShare.ts, src/data/quality.ts' `denseShare`): a level's
// own share on a dense screen held in the hand alone, the player's Resolution as chosen everywhere, and each device
// the lab plays told its own screen (node/devices.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { denseScreen, resolutionOf, sceneShareOf, SHARE_STEP } from '../../../src/core/sceneShare.ts';
import { DEVICES, screenPlaying, screenTunes } from '../node/devices.mjs';
import { tunesFrom } from '../node/commandKit.mjs';

/** the device pixels a css pixel past which a held screen is dense, and Medium's and Low's share of one (the game's:
 *  src/core/denseScreen.ts, src/data/quality.ts) */
const OVER = 3;
const SHARE = 0.75;

/** screens as players have them: their pixels, their ratio, whether the hand holds them */
const SCREENS = {
  'a 1080p monitor': { width: 1920, height: 1080, ratio: 1, held: false },
  'a 1440p monitor': { width: 2560, height: 1440, ratio: 1, held: false },
  'a 3440 by 1440 ultrawide': { width: 3440, height: 1440, ratio: 1, held: false },
  'a 4K monitor at 100%': { width: 3840, height: 2160, ratio: 1, held: false },
  'a 4K laptop at 300%': { width: 3840, height: 2160, ratio: 3, held: false },
  'a 4K touch laptop at 350%, its pointer a mouse': { width: 3840, height: 2160, ratio: 3.5, held: false },
  'a MacBook Air': { width: 2560, height: 1664, ratio: 2, held: false },
  'an iPad Pro': { width: 2732, height: 2048, ratio: 2, held: true },
  'an S25 (base)': { width: 2340, height: 1080, ratio: 3, held: true },
  'an iPhone Pro Max': { width: 2868, height: 1320, ratio: 3, held: true },
  'an S25 Edge': { width: 3120, height: 1440, ratio: 3.75, held: true },
  'a Pixel Pro': { width: 2992, height: 1344, ratio: 3.5, held: true },
};

/** The scene's size on `screen` with the Resolution `choice` at a level whose dense share is `levelShare`. */
function sceneOn(screen, choice, levelShare) {
  const dense = denseScreen(screen.ratio, screen.held, OVER);
  const share = sceneShareOf(screen.width * screen.height, resolutionOf(choice, levelShare, dense), Infinity);
  return { width: Math.floor(screen.width * share), height: Math.floor(screen.height * share), share };
}

test('on Auto a level\'s share cuts a dense phone alone: every monitor, laptop and tablet is drawn whole', () => {
  const cut = Object.entries(SCREENS).filter(([, screen]) => sceneOn(screen, 'auto', SHARE).share < 1);
  assert.deepEqual(cut.map(([name]) => name), ['an S25 Edge', 'a Pixel Pro']);
});

test('an S25 Edge on Auto is drawn at 2340 by 1080 at Medium\'s share, 56% of its pixels', () => {
  const scene = sceneOn(SCREENS['an S25 Edge'], 'auto', SHARE);
  assert.deepEqual([scene.width, scene.height], [2340, 1080]);
  assert.equal(Math.round(100 * scene.share * scene.share), 56);
});

test('a level with no share of its own draws a dense phone whole', () => {
  assert.equal(sceneOn(SCREENS['an S25 Edge'], 'auto', 1).share, 1);
});

test('a Resolution the player chose is drawn as chosen, on a dense phone at a level with a share too', () => {
  for (const choice of [1, 0.75, 0.5, 0.25]) {
    for (const [name, screen] of Object.entries(SCREENS)) {
      assert.equal(sceneOn(screen, choice, SHARE).share, choice, `${name} at ${choice}`);
    }
  }
});

test('a harness\'s budget of pixels is taken over the Resolution, in whole steps', () => {
  const phone = SCREENS['an S25 Edge'];
  const pixels = phone.width * phone.height;
  assert.equal(sceneShareOf(pixels, 1, pixels), 1);
  const share = sceneShareOf(pixels, 0.75, 518400);
  assert.ok(share * share * pixels <= 518400, 'under the budget');
  assert.equal(share / SHARE_STEP, Math.round(share / SHARE_STEP), 'a whole number of steps');
  assert.equal(sceneShareOf(pixels, 0.75, pixels), 0.75, 'a budget over what the Resolution asks changes nothing');
  assert.equal(sceneShareOf(pixels, 0.001, Infinity), SHARE_STEP, 'never under a step');
});

test('a device played is told its own screen: held or not, and its own ratio, not the played screen\'s', () => {
  for (const [name, device] of Object.entries(DEVICES)) {
    const tunes = tunesFrom(screenTunes(device));
    assert.deepEqual(tunes['?denseScreen.held'], [device.held ? 1 : 0], name);
    assert.deepEqual(tunes['?denseScreen.ratio'], [device.screen.ratio], name);
    assert.ok(screenPlaying(device).ratio > device.screen.ratio, `${name}: played at more pixels than its own`);
  }
});

test('the phone played at Medium draws the share the phone draws, the laptop its whole screen', () => {
  const sharePlayed = (device) => {
    const dense = denseScreen(device.screen.ratio, device.held, OVER);
    const played = screenPlaying(device);
    const pixels = played.width * played.ratio * played.height * played.ratio;
    return sceneShareOf(pixels, resolutionOf('auto', SHARE, dense), Infinity);
  };
  assert.equal(sharePlayed(DEVICES.phone), 0.75);
  assert.equal(sharePlayed(DEVICES['phone-hot']), 0.75);
  assert.equal(sharePlayed(DEVICES.laptop), 1);
});
