// `npm run lab -- autowave`: its command line (help, options) and its work on a side (node/commands/AGENTS.md).
import { fixtureFrom, asText, problemsIn } from '../commandKit.mjs';
import { SETUP_OPTIONS, COMMON_OPTIONS } from '../optionKit.mjs';

/** `lab autowave`, as the command line reads it and each side runs it (node/commands/AGENTS.md). */
export default {
  summary: 'Auto quality never switches a level mid-fight (from the owner: "we should never change quality '
    + 'mid-fight"): a wave fought on High at 10 frames a second, Auto must decide its step and hold it till the wave '
    + 'is won, then take it at the choice after it; `--canary` lets Auto switch any time, as before, which must be '
    + 'caught (main fails as its canary does)',
  help: 'starts a run with Auto settled on High, lets its wave come, makes the frames and the GPU slow mid-wave until '
    + 'Auto decides a step, then wins the wave: no level may switch while it is fought, and the step must come once '
    + 'it is won',
  options: {
    canary: { kind: 'switch', help: 'Auto let switch any time, as before the hold: the switch mid-wave must be caught' },
    ...SETUP_OPTIONS,
    ...COMMON_OPTIONS,
  },
  keepsPage: 'own',
  each(side, options) {
    return side.command('autoWave', { fixture: fixtureFrom(options), canary: Boolean(options.canary) });
  },
  textOf: asText,
  problemsOf: problemsIn,
};
