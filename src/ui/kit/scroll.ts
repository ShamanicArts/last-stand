// Panels that scroll (#973: a list or a page longer than its box, as CSS's `overflow: auto` scrolls one). The engine
// runs them whole (Bulwark's `ui/scroll.rs`, its `lab scrollers`): a panel styled `overflow: 'scroll'` scrolls down,
// `'across'` scrolls along its row; the engine clips it, holds it within what it holds as it's laid out, moves it by
// the wheel (gliding where its bar's look says: `scrollBar.ts`) and a finger's drag, and draws and drags its bar.
// This tells it the page's events and asks it where a panel stands.
import { uiScales } from '../scale';
import { isLayoutHeld, uiFingerDragged, uiHolding, uiInput, uiLayout, uiScrollTo, uiScrolled } from '../../engine/ui';
import { holdTooltips } from '../tooltip';
import type { Panel } from './panel';

/** `panel` scrolls from now on: down, or across its row where `sideways`. */
export function scrolls(panel: Panel, sideways = false): void {
  panel.style({ overflow: sideways ? 'across' : 'scroll' });
}

/** Whether `panel` scrolls (`scrolls`, either way). */
export const isScrolling = (panel: Panel): boolean =>
  panel.styled.overflow === 'scroll' || panel.styled.overflow === 'across';

/** `panel` scrolled to `to` (px of the reference layout), held within what's inside it. */
export function scrollTo(panel: Panel, to: number): void {
  if (!isLayoutHeld()) uiLayout();
  uiScrollTo(panel.id, to * uiScales[panel.scaled], false);
}

/** `panel` scrolled on by `by` css px (a wheel's turn), held within what's inside it. */
export function scrollBy(panel: Panel, by: number): void {
  const now = uiScrolled(panel.id);
  if (now) uiScrollTo(panel.id, now.at + by, false);
}

/** How far `panel` can be scrolled (px of the reference layout), as last laid out. */
export function scrollRoom(panel: Panel): number {
  if (!isLayoutHeld()) uiLayout();
  return (uiScrolled(panel.id)?.room ?? 0) / uiScales[panel.scaled];
}

/** Whether the last finger's press dragged a scrolling panel: its lift presses nothing (`press.ts`). */
export const pressDragged = uiFingerDragged;

/** The page's events told to the engine as this module loads, before the panels' presses (`press.ts`), so what the
 *  engine takes (a bar's press, a handle's drag, the wheel over a scroller) goes no further; the tooltips are held
 *  off while a thumb or a handle is dragged. The kit's own forwarded copies aren't the pointer's, and aren't told. */
function listen(): void {
  if (typeof window === 'undefined') return;
  const told = (e: Event): void => {
    // (a field's blur is captured here too: the window's alone is the mouse gone)
    if (e.type === 'blur' && e.target !== window) return;
    if (e.isTrusted && uiInput(e)) holdTooltips(uiHolding() === 1);
  };
  for (const type of ['wheel', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'blur']) {
    window.addEventListener(type, told, { capture: true, passive: false });
  }
  document.documentElement.addEventListener('pointerleave', told);
}
listen();
