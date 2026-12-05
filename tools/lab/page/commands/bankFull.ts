// `bankFull`, which a command's work calls by name on the page (side.command: page/commands/AGENTS.md).
import type { Lab, Report } from '../lab';
import type { BankFullOptions } from '../bankFull';

/** A bank into full stores: every item kept in the stores and the save, none thrown on the floor. */
export async function bankFull(lab: Lab, command: BankFullOptions): Promise<Report> {
  const { bankFull: measure } = await import('../bankFull');
  return measure(lab, command);
}
