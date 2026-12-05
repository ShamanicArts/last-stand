// `npm run lab -- perf`: its command line (help, options) and its work on a side (node/commands/AGENTS.md).
import { DEVICES } from '../devices.mjs';
import { labError } from '../errors.mjs';
import { fixtureFrom, playAsDevice, qualityOf, asText, problemsIn } from '../commandKit.mjs';
import { SETUP_OPTIONS, COMMON_OPTIONS } from '../optionKit.mjs';

/** `lab perf`, as the command line reads it and each side runs it (node/commands/AGENTS.md). */
export default {
  summary: 'skills cast in turn with the biome\'s foes coming, every frame timed as the game\'s performance report '
    + 'times it (the frame, the update by stage, the render, the GPU by pass, the draws, triangles and the '
    + 'particles\' fill), on a phone\'s screen, boot and CPU if asked, or as a slow device players reported '
    + '(`--device`: its frame rate there, its GPU played by this one drawing its screen at more pixels); `--village` '
    + 'the lobby\'s village standing and walking, `--fly` the dev tool\'s free camera flown over it (round it high '
    + 'and low and across it, twice: where each leg\'s dearest frames were)',
  help: 'skills cast in turn as the player casts them, the biome\'s foes coming at the hero, and every frame timed '
    + 'as the game\'s performance report times it, by the browser\'s clock with the game drawn and waited out on '
    + 'the GPU: the frame, the update by stage, the render, the GPU by pass (where the browser times it), the '
    + 'draws, triangles and particles, standing before the first press and from each press on; a cast never made, '
    + 'a shader compiled as it\'s timed and a canary unseen are problems (a phone\'s: --screen 832x384@3.75 '
    + '--quality low@518400 --throttle 4; --class mage)',
  argument: 'skills',
  mayOmit: true,
  // (`check --every`'s command line: a walk round the village: its skills are the caller's)
  audit: ['--village'],
  options: {
    biome: {
      kind: 'choice',
      choices: ['crypt', 'forest'],
      usage: 'crypt|forest',
      help: 'the biome (forest by default)',
    },
    coming: {
      kind: 'text',
      usage: 'foe',
      help: 'in place of skills: --foes of this one kind (mossback, husk...) risen in a block ahead and walking at '
        + 'the hero, every one in view, timed as they come (the hero unhurt)',
    },
    village: {
      kind: 'switch',
      help: 'in the lobby\'s village instead, no skills: the hero standing on its square, then walking (--at, '
        + '--facing where he stands)',
    },
    parts: {
      kind: 'switch',
      help: 'after the phases, the biggest draws timed on the GPU, each drawn and hidden in turns',
    },
    spin: {
      kind: 'switch',
      help: 'with --village, the view turned right round on the spot three times, each turn a phase',
    },
    fly: {
      kind: 'switch',
      help: 'with --village, the dev tool\'s free camera flown over it: round it high, round it low and '
        + 'across it, each a phase, with where its dearest frames were',
    },
    hour: {
      kind: 'number',
      usage: 'h',
      help: 'with --village, the hour it\'s lit for (0 to 24: by night its lamps are lit)',
    },
    facing: { kind: 'number', usage: 'degrees', help: 'the way the hero faces and casts (0, +z, by default)' },
    at: SETUP_OPTIONS.at,
    view: SETUP_OPTIONS.view,
    gear: SETUP_OPTIONS.gear,
    tune: SETUP_OPTIONS.tune,
    foes: {
      kind: 'number',
      usage: 'n',
      help: 'how many of the biome\'s commonest foes come at him (10 by default; 0: none)',
    },
    wave: {
      kind: 'number',
      usage: 'n',
      help: 'wave n set off as the run sends it and let fill the arena before the casts, in place of --foes '
        + '(its own mix of foes, as many standing as it lets stand)',
    },
    apart: { kind: 'number', usage: 's', help: 'from one press to the next (1 s by default)' },
    after: { kind: 'number', usage: 's', help: 'from the last press to the end (4 s by default)' },
    quality: {
      kind: 'text',
      usage: 'level[@pixels]',
      help: 'the quality level (high, medium, low) and the most pixels the scene renders, as Auto settles on them '
        + '(low@518400: a phone\'s, Auto at its lowest; as the page has it by default), put to use before the '
        + 'set-up, the hero built at its detail',
    },
    throttle: { kind: 'number', usage: 'n', help: 'the CPU this many times slower (1 by default; 4: a phone\'s)' },
    particles: {
      kind: 'number',
      usage: 'n',
      help: 'every particle the game spawns spawned n times, each copy a little apart in its place, speed and '
        + 'size: the fight as dense as a game n times as rich in particles (100: the owner\'s target)',
    },
    partners: {
      kind: 'number',
      usage: 'k',
      help: 'k partners (1 to 3, the other classes) walking round the hero, posed and drawn as a co-op game '
        + 'holds a party\'s others: the report\'s party of four',
    },
    crowd: {
      kind: 'number',
      usage: 'k',
      help: 'with --wave, each of the wave\'s foes k times, k times as many let stand at once: the fight as '
        + 'crowded as a game k times as rich in foes (10, 100: the owner\'s targets)',
    },
    swarm: {
      kind: 'choice', choices: ['hybrid', 'ecs'], usage: 'hybrid|ecs',
      help: 'opt into experimental swarm AI, rendering and Bulwark physics on this side of a wave comparison',
    },
    budget: {
      kind: 'number',
      usage: 'share',
      help: 'the engine\'s fill budget for the particles, times the scene\'s pixels (0: none): past it a share of '
        + 'them is drawn, each brighter by the light of those let go',
    },
    device: {
      kind: 'choice',
      choices: Object.keys(DEVICES),
      usage: Object.keys(DEVICES).join('|'),
      help: 'played as a device players reported a slow game on (lab/node/devices.mjs): its screen, CPU and '
        + 'quality, and its GPU played by this one drawing its screen at more pixels; each phase says the frame '
        + 'and frames a second it would have there',
    },
    frames: { kind: 'switch', help: 'list every frame: its time, the page\'s work by stage, what it drew' },
    lobby: {
      kind: 'switch',
      help: 'cast in the lobby, the run abandoned for it (its camera lower and nearer than a run\'s; no foes come)',
    },
    canary: {
      kind: 'switch',
      help: 'plant costs the measure must see: the hero\'s update 2 ms slower, the scene drawn twice',
    },
    ...COMMON_OPTIONS,
  },
  check(options) {
    if (options.foes !== undefined && !(options.foes >= 0)) throw labError('perf --foes: 0 or more');
    if (options.wave !== undefined && !(options.wave >= 1)) throw labError('perf --wave: 1 or more');
    if (options.wave !== undefined && (options.village || options.lobby)) throw labError('perf --wave: in a run');
    if (options.apart !== undefined && !(options.apart > 0)) throw labError('perf --apart: more than 0 s');
    if (options.after !== undefined && !(options.after > 0)) throw labError('perf --after: more than 0 s');
    if (options.throttle !== undefined && !(options.throttle >= 1)) throw labError('perf --throttle: 1 or more');
    if (options.particles !== undefined && !(options.particles >= 1)) throw labError('perf --particles: 1 or more');
    if (options.budget !== undefined && !(options.budget >= 0)) throw labError('perf --budget: 0 or more');
    if (options.crowd !== undefined && !(options.crowd >= 1)) throw labError('perf --crowd: 1 or more');
    if (options.partners !== undefined && !(options.partners >= 1 && options.partners <= 3)) {
      throw labError('perf --partners: 1 to 3');
    }
    if (options.crowd !== undefined && options.wave === undefined) throw labError('perf --crowd: with --wave');
    if (options.quality !== undefined) qualityOf(options.quality);
    if (options.swarm && options.wave === undefined) throw labError('perf --swarm: with --wave');
    if (options.device) playAsDevice(options);
    if (options.coming && (options.village || options.lobby || options.wave !== undefined)) {
      throw labError('perf --coming: in a run, without --wave');
    }
    if (options.coming && options._.length) throw labError('perf --coming: no skills');
    const castless = options.village || options.coming;
    if (!castless && options._.length === 0) throw labError('perf needs its skills (or --village, --coming)');
    if (options.spin && !options.village) throw labError('perf --spin: with --village');
    if (options.fly && !options.village) throw labError('perf --fly: with --village');
    if (options.fly && options.spin) throw labError('perf --fly: without --spin');
  },
  each(side, options) {
    const device = options.device ? DEVICES[options.device] : undefined;
    const tune = fixtureFrom(options).tune;
    const command = {
      device: device && {
        name: options.device,
        what: device.what,
        gpu: device.gpu,
        screen: device.screen,
        pageWork: device.pageWork,
      },
      casts: options._[0]?.split(',') ?? [],
      biome: options.biome ?? 'forest',
      view: options.view ?? 'top',
      facing: options.facing ?? 0,
      at: options.at,
      gear: options.gear,
      tune,
      foes: options.foes === undefined ? 10 : Math.round(options.foes),
      wave: options.wave === undefined ? undefined : Math.round(options.wave),
      apart: options.apart ?? 1,
      after: options.after ?? 4,
      quality: options.quality === undefined ? undefined : qualityOf(options.quality),
      throttle: options.throttle ?? 1,
      particles: options.particles === undefined ? 1 : Math.round(options.particles),
      budget: options.budget,
      crowd: options.crowd === undefined ? 1 : Math.round(options.crowd),
      partners: options.partners === undefined ? 0 : Math.round(options.partners),
      frames: Boolean(options.frames),
      lobby: Boolean(options.lobby),
      coming: options.coming,
      canary: Boolean(options.canary),
      village: Boolean(options.village),
      parts: Boolean(options.parts),
      hour: options.hour,
      spin: Boolean(options.spin),
      fly: Boolean(options.fly),
    };
    return side.command('perf', command);
  },
  textOf: asText,
  problemsOf: problemsIn,
};
