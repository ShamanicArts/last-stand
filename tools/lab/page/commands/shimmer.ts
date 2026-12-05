// `shimmer`, which a command's work calls by name on the page (side.command: page/commands/AGENTS.md).
import type { ShimmerOptions } from '../shimmer';
import type { Lab, Report } from '../lab';

/** What is thin in every place read as he walks and strafes past it: none may shimmer. */
export async function shimmer(lab: Lab, command: ShimmerOptions): Promise<Report> {
  const { shimmer: measure } = await import('../shimmer');
  return measure(lab, command);
}
