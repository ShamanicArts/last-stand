// The page entry point for `lab levelswitch`.
import type { Lab, Report } from '../lab';
import type { LevelSwitchOptions } from '../levelSwitch';

/** A quality level and a Resolution switched in play, each frame's draws left out counted till it draws whole. */
export async function levelSwitch(lab: Lab, options: LevelSwitchOptions): Promise<Report> {
  const { measureLevelSwitch } = await import('../levelSwitch');
  return measureLevelSwitch(lab, options);
}
