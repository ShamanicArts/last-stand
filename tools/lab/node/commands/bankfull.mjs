// `npm run lab -- bankfull`: its command line (help, options) and its work on a side (node/commands/AGENTS.md).
import { fixtureFrom, asText, problemsIn } from '../commandKit.mjs';
import { SETUP_OPTIONS, COMMON_OPTIONS } from '../optionKit.mjs';

/** `lab bankfull`, as the command line reads it and each side runs it (node/commands/AGENTS.md). */
export default {
  summary: 'a bank into full stores (from play: "finished a match, all items got dropped"): the inventory and the '
    + 'stash filled, a bag of 100 of every rarity banked through the wave\'s Bank and the summary; none may land on '
    + 'the lobby floor, every one in a store and in the save loaded back; `--canary` takes a banked item out',
  help: 'fills the hero\'s 40 + 40, starts a run, gains a bag of 100 items, clears the wave, presses Bank and closes '
    + 'the summary back to the village: every banked item and every stored one must be in the stores and in the save '
    + 'as loaded again, and none on the lobby floor (whose names run out and are lost)',
  options: {
    canary: { kind: 'switch', help: 'take one banked item out of the profile once the bank is made, which must be caught' },
    ...SETUP_OPTIONS,
    ...COMMON_OPTIONS,
  },
  keepsPage: 'own',
  each(side, options) {
    return side.command('bankFull', { fixture: fixtureFrom(options), canary: Boolean(options.canary) });
  },
  textOf: asText,
  problemsOf: problemsIn,
};
