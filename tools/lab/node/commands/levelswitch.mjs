// `npm run lab -- levelswitch`: its command line (help, options) and its work on a side (node/commands/AGENTS.md).
import { asText, picturePairs, problemsIn, textWithMoments } from '../commandKit.mjs';
import { COMMON_OPTIONS } from '../optionKit.mjs';

/** `lab levelswitch`, as the command line reads it and each side runs it (node/commands/AGENTS.md). */
export default {
  summary: 'a quality level and Resolution switched in play leave no draw out of any frame (boot at the first stop)',
  help: 'switches the page from stop to stop in play (a level and a Resolution, as verylow@25) and counts, frame by '
    + 'frame, the draws left out for a pipeline still compiling and the pipelines first asked for in play, until it '
    + 'draws whole; pictures the first frames after each switch. Boot at the first stop\'s level (--boot verylow)',
  options: {
    stops: { kind: 'list', usage: 'verylow@25,high', help: 'the stops in turn, the first where the page starts' },
    'boot-resolution': {
      kind: 'choice',
      choices: ['1', '0.75', '0.5', '0.25'],
      usage: '1|0.75|0.5|0.25',
      help: 'the saved Resolution the page boots at (the first stop\'s, as a player who saved it)',
    },
    biome: {
      kind: 'choice',
      choices: ['forest', 'crypt'],
      usage: 'forest|crypt',
      help: 'switched in a run on that battleground, its first wave\'s foes come, not in the village',
    },
    canary: {
      kind: 'switch',
      help: 'the engine fits drawing straight onto the screen at once (rust.directAside 0): draws must be left out',
    },
    ...COMMON_OPTIONS,
  },
  each(side, options) {
    return side.command('levelSwitch', {
      stops: options.stops,
      canary: Boolean(options.canary),
      biome: options.biome,
    });
  },
  // (its moments written: the first frames after each switch, beside main's with --ab)
  finish(results, options, session) {
    return textWithMoments(results, session.outFor('levelswitch'), session.browser);
  },
  textOf: asText,
  problemsOf: problemsIn,
  pictures: picturePairs,
};
