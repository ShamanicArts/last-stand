// A house's door glowing as the hero comes near it, so it reads as a thing to use (from play: "we need to give the
// door some light when you come near... and glowing... to tell that its interactible... its sometimes too dark when
// its not against the sun"). Each door's leaf and iron are registered here by its object's id (data/houses.ts
// `HOUSE_OBJECTS`: `<house>Door` outside, `<house>Out` in its room), and game/doorGlow.ts eases their glow: an
// emissive's strength, a number the engine reads each frame, so nothing compiles.
import type { LitMaterial } from '../engine/api/index.ts';

/** the glow's colours, a warm ember in the paint and a duller one in the iron, and their strengths at full */
export const DOOR_GLOW = { leaf: 0xff7a3c, leafBy: 0.025, iron: 0xffb070, ironBy: 0 };

const doors = new Map<string, { leaf: LitMaterial; iron: LitMaterial }>();

/** Door `id`'s leaf and iron, from now on glowed by `glowDoor` (dark until then). */
export function glowingDoor(id: string, leaf: LitMaterial, iron: LitMaterial): void {
  leaf.emissive.set(DOOR_GLOW.leaf);
  iron.emissive.set(DOOR_GLOW.iron);
  leaf.emissiveIntensity = 0;
  iron.emissiveIntensity = 0;
  doors.set(id, { leaf, iron });
}

/** Door `id` glowing at `share` of its full glow (0: none). Doors sharing materials (the rooms') glow together. */
export function glowDoor(id: string, share: number): void {
  const door = doors.get(id);
  if (!door) return;
  door.leaf.emissiveIntensity = DOOR_GLOW.leafBy * share;
  door.iron.emissiveIntensity = DOOR_GLOW.ironBy * share;
}
