// Shared minimap geometry constants kept in a leaf module so `minimapGpu.ts`, `ping.ts`, and `hud.ts` never form an
// initialization cycle.

/** How many metres across the run minimap shows (its 200 px reference width). */
export const MINIMAP_METRES = 64;

/** How much larger the hero's arrow is on the village's minimap, which is drawn smaller than a fight's. */
export const VILLAGE_ARROW = 1.4;
