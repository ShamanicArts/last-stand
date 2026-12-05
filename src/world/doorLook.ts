// The look of a house's door: a leaf and iron of their own, so the door reads as a thing to use against the walls
// round it (from play: "using same texture as wall is lame... it needs to stand out as interactible object": its
// leaf was the cottages' own planks and its iron those planks darkened). The leaf is painted flat over a fine grain
// (the bow's wood, `bowWood`, its relief alone: its colour drew dark streaks across the paint, read as cracks over
// the carving, a review), the iron hammered (the stash chest's straps).
// Both maps are made for the heroes and the chest already, at the same repeat, so a door makes no texture of its own;
// the village's and each room's doors take a pair each (the village's thin as its houses do: world/village.ts).
import { LitMaterial } from '../engine/api/index.ts';
import { bowWood, hammered, pbrMaterialMaps } from '../core/textures';

/** the leaf's paint over the grain, matte (`paintRough`: under the bow's lacquer, its roughness map, the lamps drew
 *  bright streaks down every board, 31 of `lab doors`' 48 looks), its grain's relief, and how far the grain is drawn
 *  out along a board and the iron's dents drawn in (`uvs`: through the door's own uvs, so no map is copied: at a
 *  bow's scale the grain waved across a door and the dents read as molten iron); the iron's dark, and how metal and
 *  rough it is, and its dents' relief (wrought, not polished: at 0.75 metal and 0.55 rough its straps' edges shone as
 *  dotted lines across the door from the top view, #912; hammered at 0.7 rough and full relief, its dents glinted gold
 *  under the lamps, the studded door's at noon too). The iron's colour is near white because the hammered map is
 *  dark already and multiplies it: at 0x2a2c31 and 0.4 metal its straps drew 5 of 255, flat black, their nails and
 *  forging unseen (a review); the grain is drawn out across (at 1, its streaks read the panels as boards) */
export const DOOR_LOOK = {
  paint: 0x431612, paintRough: 0.85, grainRelief: 0.15, iron: 0xc8c8cc, metalness: 0.1, roughness: 0.85, dentRelief: 0.5,
  uvs: { grain: [0.45, 0.35] as const, dents: [1.5, 1.5] as const },
};

/** A door's leaf: its paint over a fine grain, the grain along each board (`grained`, world/props.ts boxWithUV). */
export function doorLeafMaterial(): LitMaterial {
  const { normalMap, normalScale } = pbrMaterialMaps(bowWood(), 1, DOOR_LOOK.grainRelief);
  return new LitMaterial({
    normalMap, normalScale, color: DOOR_LOOK.paint, roughness: DOOR_LOOK.paintRough, userData: { grained: true },
  });
}

/** A door's iron, hammered, evenly dull (with the chest's roughness map its dents' polished tops caught the lamp by
 *  Odo's door as bright lines, whatever the paint beside them). */
export function doorIronMaterial(): LitMaterial {
  const { map, normalMap, normalScale } = pbrMaterialMaps(hammered(), 1, DOOR_LOOK.dentRelief);
  return new LitMaterial({
    map, normalMap, normalScale, color: DOOR_LOOK.iron, metalness: DOOR_LOOK.metalness, roughness: DOOR_LOOK.roughness,
  });
}
