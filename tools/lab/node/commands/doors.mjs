// `npm run lab -- doors`: its command line (help, options) and its work on a side (node/commands/AGENTS.md).
import { picturePairs, asText, problemsIn, textWithPictureFiles } from '../commandKit.mjs';
import { COMMON_OPTIONS } from '../optionKit.mjs';

/** `lab doors`, as the command line reads it and each side runs it (node/commands/AGENTS.md). */
export default {
  summary: 'every house\'s door close to, as a player walking up to it sees it, from outside its cottage and from '
    + 'inside its room, square on, from aside and close to, at noon and midnight: each pictured, its leaf read for thin '
    + 'bright lines (light through the boards\' gaps), and each style\'s triangles, meshes and GPU bytes said; '
    + '`--only` the houses whose id holds it, `--lit` the scene lit evenly besides (its make judged against a '
    + 'reference, no leaf read), `--glow` each door read dark and lit by the hero beside it (game/doorGlow.ts), `--canary` white slivers hung down the first door',
  help: 'every house\'s door close to, outside and in, by day and night; bright lines on its leaf, its cost',
  options: {
    only: { kind: 'text', usage: 'id', help: 'the houses whose id holds this alone' },
    lit: { kind: 'switch', help: 'the scene lit evenly besides, to judge each door\'s make; no leaf read' },
    glow: { kind: 'switch', help: 'each door read dark and lit by the hero beside it, and dark again as he walks off' },
    canary: { kind: 'switch', help: 'white slivers down the first door\'s leaf, which must be found' },
    ...COMMON_OPTIONS,
  },
  async each(side, options) {
    const asked = { only: options.only ?? '', canary: Boolean(options.canary), lit: Boolean(options.lit),
      glow: Boolean(options.glow) };
    return side.command('doorsHere', asked);
  },
  finish(results, options, session) {
    return textWithPictureFiles(results, session.outFor('doors'));
  },
  textOf: asText,
  problemsOf: problemsIn,
  pictures: picturePairs,
};
