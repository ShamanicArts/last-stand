// `lab ui`'s `perfLow` state (`../uiKit.ts` `Steps`): the performance overlay at 60 and 12 frames a second, whole and
// mini, its words held to their own widths (`../uiPerfLow.ts`).
import { closePerfLow, PERF_LOW_PLANTED, perfLowChecked, perfLowPictures } from '../uiPerfLow';
import { caught } from '../uiKit';
import type { Steps } from '../uiKit';

const STATE: Steps = {
  order: 355,
  inRun: true,
  open: () => undefined,
  close: closePerfLow,
  check: (canary, lab) => perfLowChecked(lab, canary),
  pictures: perfLowPictures,
  canary: caught(...PERF_LOW_PLANTED),
};
export default STATE;
