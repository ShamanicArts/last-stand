// `lab ui`'s `barsFull` state (`../uiKit.ts` `Steps`): the bottom bar's readings with the hero full on maxima that
// aren't whole, each saying its most and never more (`../uiBarsFull.ts`).
import { BARS_FULL_PLANTED, barsFullShown, closeBarsFull, openBarsFull } from '../uiBarsFull';
import { caught } from '../uiKit';
import type { Steps } from '../uiKit';

const STATE: Steps = {
  order: 332,
  inRun: true,
  open: openBarsFull,
  close: closeBarsFull,
  check: barsFullShown,
  canary: caught(...BARS_FULL_PLANTED),
};
export default STATE;
