// `autoWave`, which a command's work calls by name on the page (side.command: page/commands/AGENTS.md).
import type { Lab, Report } from '../lab';
import type { AutoWaveOptions } from '../autoWave';

/** Auto quality fed slow frames mid-wave: no level switched till the wave is won. */
export async function autoWave(lab: Lab, command: AutoWaveOptions): Promise<Report> {
  const { measureAutoWave } = await import('../autoWave');
  return measureAutoWave(lab, command);
}
