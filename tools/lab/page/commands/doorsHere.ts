// `doorsHere`, which a command's work calls by name on the page (side.command: page/commands/AGENTS.md).
import type { Lab, Report } from '../lab';

/** What `lab doors` asks: the houses whose id holds `only` (every one when empty), and whether to plant its canary. */
export interface DoorsCommand {
  only: string;
  /** white slivers hung down the first door's leaf, which every reading must find */
  canary: boolean;
  /** the scene lit evenly besides, to judge each door's make (its leaf not read) */
  lit?: boolean;
  /** each door read dark and lit by the hero beside it instead (game/doorGlow.ts) */
  glow?: boolean;
}

/** `lab doors`: every house's door close to, outside and in, by day and night, a line a picture. */
export async function doorsHere(lab: Lab, command: DoorsCommand): Promise<Report> {
  if (command.glow) {
    const { doorsGlow } = await import('../doorsGlow');
    const glowed = await doorsGlow(lab, command.only, command.canary);
    const head = `the doors' glow: ${glowed.lines.length} readings, ${glowed.problems.length} problems`;
    const problems = [...glowed.problems];
    if (glowed.caught === false) problems.push('canary: a door held dark read as lit');
    const said = glowed.caught === null ? [] : [`canary ${glowed.caught ? 'caught' : 'missed'}`];
    return { text: [head, ...said, ...glowed.lines].join('\n'), problems, moments: glowed.moments };
  }
  const { doors } = await import('../doorsLook');
  const { doorCosts } = await import('../doorsCost');
  const costs = doorCosts().map((cost) => `a door ${cost.name}: ${cost.triangles} triangles in ${cost.meshes} meshes, `
    + `${(cost.bytes / 1024).toFixed(0)} KB on the GPU`);
  const { lines, problems, moments, caught } = await doors(lab, command.only, command.canary, command.lit ?? false);
  const head = `the doors: ${lines.length} looks, ${problems.length} with bright lines down the leaf`;
  const all = [...problems];
  if (caught === false) all.push('canary: the white slivers down the leaf went unseen');
  const said = caught === null ? [] : [`canary ${caught ? 'caught' : 'missed'}`];
  return { text: [head, ...said, ...costs, ...lines].join('\n'), problems: all, moments };
}
