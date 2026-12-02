// A partner inspected in the village (from play: "need a way to inspect other player's gear in coop, maybe (E) Inspect
// on another player. And should be possible to trade from there too", and "add friend and trade should both be
// possible from (E)Inspect option"): standing by a partner in the lobby, E (the touch Use button, which names it) opens
// a window of what he wears, a row a slot, each item with its tooltip (against what this hero wears in that slot when
// he can wear it too), his gear level and best wave, and Trade (net/trade.ts, as the room's list asks it) and Add
// friend (net/befriend.ts: his game asked, its Accept or Not now said back). E again, Close, Esc or walking off puts
// it away. What he wears is his look as his game sends it (`lookOf`): nothing new crosses the link for it.
import { screen } from '../../screenKit';
import { dialog, dialogOpen } from '../../dialogs';
import { G } from '../../../state';
import { SLOTS } from '../../../data/items';
import { rarityOf } from '../../../loot/items';
import { usableBy } from '../../../loot/trade';
import { lookOf, partners, peerIdOf } from '../../../net/session';
import { askProblem, askTrade, onTradeChange } from '../../../net/trade';
import { friendsView, onFriends } from '../../../net/friends';
import { signedIn } from '../../../loot/cloud';
import {
  answerBefriend, askBefriend, befriendAsking, befriendNote, befriendPhase, onBefriend,
} from '../../../net/befriend';
import { sameTag } from '../../../net/nameTag';
import { offerUseWhen, objectNearAt, takeKeyWhen } from '../../../game/keyTakers';
import { spendPress, wasPressed } from '../../../core/input';
import { heroSelectOpen } from '../../heroSelect';
import { bindTooltip, hideTooltip, itemTooltip, itemTooltipHTML } from '../../tooltip';
import { itemIconSVG } from '../../itemIcons';
import { bestOf, gearLevel, nameOf } from '../../coop';
import { portraitHtml } from '../../portraitPicker';
import { anchorLabel, promptArt } from '../../floaters';
import { ORDER, type Label } from '../../overlay/layer';
import { CLASSES } from '../../../data/classes';
import { sfx } from '../../../core/audio';
import { idOpen } from '../../domCache';
import type { Player } from '../../../entities/player';
import type { Item, Slot } from '../../../types';

const $ = <T extends Element = HTMLElement>(s: string, root: ParentNode = document): T => root.querySelector<T>(s)!;
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** how near a partner the hero stands to inspect him (m, between their middles), and how far off the window stays */
const REACH = 2.2;
const LEAVE = 1.5;
/** how high over the partner's feet the prompt stands, past his name tag (a share of his height, and m over it) */
const PROMPT_UP = 0.45;
/** the prompt's look: the village's objects' own (`syncLabels` in `game/village.ts`) */
const LOOK = { face: 'display', size: 14, weight: 700, spacing: 0.5, color: '#ffe7b0' } as const;
/** each slot as the window names it */
const SLOT_NAMES: Record<Slot, string> = {
  weapon: 'Weapon', offhand: 'Off hand', head: 'Head', chest: 'Chest', hands: 'Hands', amulet: 'Amulet', ring: 'Ring',
};

/** the partner inspected (null: the window is down) */
let shownFor: Player | null = null;
/** the partner's peer id as the window opened (null: one's own hero, the lab's `ui` states') */
let shownId: string | null = null;
/** the partner near enough to inspect this frame */
let near: Player | null = null;
let prompt: Label | null = null;

/** Whether the window is up. */
export const inspectOpen = (): boolean => idOpen('inspect');
dialog({ open: inspectOpen, close: () => closeInspect() });

/** Whether the window may stay up: the lobby, its hero up and walking it, nothing open over it. */
const mayStay = (): boolean => G.mode === 'menu' && !G.menuOpen && !heroSelectOpen() && !G.player.sitting.pose;
/** Whether E may open it now: as it may stay, and no seat outlined under the cursor taking E (a seat under the cursor
 *  as the window is up leaves it up: the room gathers by the campfire's logs, and it shut as the cursor fell on one) */
const mayInspect = (): boolean => mayStay() && !G.player.sitting.takesKey;

/** How far partner `p` stands from this game's hero (m), on the same floor (a partner in another house is away). */
const distanceTo = (p: Player): number => Math.hypot(p.pos.x - G.player.pos.x, p.pos.z - G.player.pos.z);

/** The partner the hero stands by, nearer than the village's object he's near: the one E inspects. */
function partnerNear(): Player | null {
  if (!mayInspect() || (dialogOpen() && !inspectOpen())) return null;
  let best: Player | null = null;
  let bestAt = Math.min(REACH, objectNearAt());
  for (const p of partners()) {
    if (p.away || !p.alive) continue;
    const at = distanceTo(p);
    if (at < bestAt) {
      best = p;
      bestAt = at;
    }
  }
  return best;
}

takeKeyWhen(() => near !== null);
offerUseWhen(() => (near && !inspectOpen()
  ? { verb: `Inspect ${nameOf(near)}`, use: () => openInspect(near!) } : null));

/** The window up on partner `p`. */
export function openInspect(p: Player): void {
  shownFor = p;
  shownId = peerIdOf(p);
  $('#inspect').classList.remove('hidden');
  sfx.click();
  renderInspect();
}

/** The window put away. */
export function closeInspect(): void {
  if (!shownFor && !inspectOpen()) return;
  shownFor = null;
  hideTooltip();
  $('#inspect').classList.add('hidden');
}

/** Partner `p`'s card as this window shows his items: a row a slot. */
function slotRow(slot: Slot, item: Item | undefined, partner: Player): HTMLElement {
  const row = document.createElement('li');
  row.className = 'in-slot';
  const square = document.createElement('div');
  if (item) {
    const color = rarityOf(item.rarity).color;
    square.className = 'sitem';
    square.style.setProperty('--c', color);
    square.style.color = color;
    square.innerHTML = itemIconSVG(item);
    // (against what this hero wears there, when he could wear it: another class's item has nothing to set it beside)
    const mine = usableBy(item, G.profile.classId);
    bindTooltip(square, () => ({
      ...(mine ? itemTooltip(item)() : itemTooltipHTML(item)),
      foot: `Worn by ${esc(nameOf(partner))}`,
    }));
  } else square.className = 'sitem in-empty';
  const name = item
    ? `<b style="color:${rarityOf(item.rarity).color}">${esc(item.name)}</b>` : '<b class="none">Nothing worn</b>';
  row.append(square);
  row.insertAdjacentHTML('beforeend', `<span class="in-slot-name"><small>${SLOT_NAMES[slot]}</small>${name}</span>`);
  return row;
}

/** Whether partner `p` is a friend already, by his name tag (the friends list names its friends so). */
const friendAlready = (p: Player): boolean =>
  !!friendsView()?.friends.some((friend) => sameTag(friend.name, nameOf(p)));

/** The Add friend button as it stands with partner `id`, and why it's off (null: it's on). */
function friendButton(p: Player, id: string): { label: string; why: string | null; primary: boolean } {
  if (!signedIn()) return { label: 'Add friend', why: 'Friends need you signed in to cloud saves.', primary: false };
  if (!friendsView()) return { label: 'Add friend', why: 'Reading your friends…', primary: false };
  if (friendAlready(p)) return { label: 'Friends', why: `${nameOf(p)} is a friend already.`, primary: false };
  const phase = befriendPhase(id);
  if (phase === 'asks') return { label: 'Accept friend', why: null, primary: true };
  if (phase === 'asked') return { label: 'Asked', why: `Waiting for ${nameOf(p)} to answer.`, primary: false };
  return { label: 'Add friend', why: null, primary: false };
}

/** Draws the window for the partner inspected. */
function renderInspect(): void {
  const p = shownFor;
  if (!p) return;
  const look = lookOf(p);
  const id = peerIdOf(p);
  $('#inspect-title').textContent = nameOf(p);
  const cls = $('#inspect-class');
  cls.textContent = p.cls.name;
  cls.style.color = CLASSES[p.cls.id]?.accent ?? '';
  $('#inspect-face').innerHTML = portraitHtml(p);
  const best = bestOf(look);
  $('#inspect-stats').innerHTML = `<span class="coop-stat"><b>${gearLevel(look)}</b><small>Gear</small></span>`
    + `<span class="coop-stat"><b>${best === null ? '–' : best}</b><small>Best</small></span>`;
  $('#inspect-gear').replaceChildren(...SLOTS.map((slot) => slotRow(slot, look?.eq[slot], p)));
  const trade = $<HTMLButtonElement>('#inspect-trade');
  const tradeWhy = id ? askProblem(id) : 'Not in the room';
  trade.disabled = !!tradeWhy;
  trade.title = tradeWhy ?? '';
  const friend = $<HTMLButtonElement>('#inspect-friend');
  const button = id ? friendButton(p, id) : { label: 'Add friend', why: 'Not in the room', primary: false };
  friend.textContent = button.label;
  friend.disabled = !!button.why;
  friend.title = button.why ?? '';
  friend.classList.toggle('primary', button.primary);
  $('#inspect-line').textContent = (id && befriendNote(id)) || tradeWhy || button.why || '';
}

/** The ask at the top of the screen from a partner who wants to be friends, the first of them. */
function renderAsk(): void {
  const from = befriendAsking()[0];
  const p = from ? partners().find((each) => peerIdOf(each) === from) : undefined;
  $('#befriend-ask').classList.toggle('hidden', !p);
  if (p) $('#befriend-ask-text').innerHTML = `<b>${esc(nameOf(p))}</b> asks to be friends`;
}

/** Either changed: the window and the ask drawn again. */
function changed(): void {
  renderInspect();
  renderAsk();
}

function initInspect(): void {
  onTradeChange(changed);
  onFriends(changed);
  onBefriend(changed);
  $('#inspect-close').onclick = () => { sfx.click(); closeInspect(); };
  $('#inspect').onclick = (e) => { if (e.target === $('#inspect')) closeInspect(); };
  $('#inspect-trade').onclick = () => {
    const id = shownFor && peerIdOf(shownFor);
    if (!id || askProblem(id)) return;
    sfx.click();
    askTrade(id);
    closeInspect();
  };
  $('#inspect-friend').onclick = () => {
    const id = shownFor && peerIdOf(shownFor);
    if (!id) return;
    sfx.click();
    if (befriendPhase(id) === 'asks') void answerBefriend(id, true);
    else askBefriend(id);
  };
  const answer = (yes: boolean) => () => {
    const from = befriendAsking()[0];
    if (!from) return;
    sfx.click();
    void answerBefriend(from, yes);
  };
  $('#befriend-ask-yes').onclick = answer(true);
  $('#befriend-ask-no').onclick = answer(false);
}

/** The prompt over the partner the hero stands by: set going once, placed each frame by the overlay. */
function showPrompt(): void {
  if (prompt) return;
  prompt = anchorLabel(ORDER.tag, () => {
    const p = near && !inspectOpen() ? near : null;
    if (!p) return null;
    return { x: p.pos.x, y: p.obj.position.y + p.model.height * (1 + PROMPT_UP), z: p.pos.z };
  }, true);
  prompt.ay = 0.5;
  prompt.show(promptArt('E', 'Inspect', LOOK));
}

/** The partner shown, as his copy stands now: a copy built again (his look, his colour or his class come after he
 *  joined) is another `Player`, and the window kept to the old one shut as he left `G.players`. */
function followShown(): Player | null {
  if (!shownFor || !shownId) return shownFor;
  const now = partners().find((each) => peerIdOf(each) === shownId);
  if (now && now !== shownFor) {
    shownFor = now;
    renderInspect();
  }
  return shownFor;
}

/** Every frame: the partner near, E opening or putting away the window, and the window put away as he walks off. */
function updateInspect(): void {
  near = partnerNear();
  if (near) showPrompt();
  const p = followShown();
  // (a partner gone from the room is gone from `G.players`; the lab's `ui` states show one's own hero)
  if (p && (!mayStay() || !G.players.includes(p) || p.away || distanceTo(p) > REACH + LEAVE)) closeInspect();
  if (!wasPressed('e')) return;
  if (inspectOpen()) {
    spendPress('e');
    closeInspect();
  } else if (near) {
    spendPress('e');
    openInspect(near);
  }
}

// (a screen of its own, started and stepped each frame by ui/screens.ts)
screen({ init: initInspect, frame: updateInspect });
