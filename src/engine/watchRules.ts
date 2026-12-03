// What the frame's watches of the materials and geometries in use know of each (`useWatch.ts`, #973): a material's
// parts are its textures, and it's polled where its look's numbers follow the game's uniforms or its see-through
// kind's flags the house rule; a geometry's parts are its attributes and its index, and none is polled.
import { Attribute, Geometry, type Texture } from './api/index.ts';
import { lookOf } from './custom';
import type { AnyMaterial } from './materials';
import { UseWatch } from './useWatch';
import { itemGlowUniforms, type KitLooks } from '../core/materials';

/**
 * Whether a kit's `material` has numbers of its own that move as the game runs: a fur's sway (its clock, its lag)
 * or a worn item's glow (its clock). The kit's flash, dissolve, frost and char are its thing's (`ownNumbers.ts`),
 * and what else a kit's material shows (its glow's colour, its hood's shade, its hair's colour) is told as it's set
 * (`noteChanged`: `ItemGlows.set`, `shade` and `setHair` in models/head.ts). Every foe's material was asked every
 * frame whether these had moved: a third of a slowed CPU's render at wave 36.
 */
function kitMoves(material: AnyMaterial): boolean {
  const fur = material.userData.fur as { lag?: { value?: { isVector3?: boolean } } } | undefined;
  return !!fur?.lag?.value?.isVector3;
}

const isPlaceholder = (map: Texture | null | undefined): boolean => {
  if (!map) return false;
  const image = map.image as { width?: number } | null | undefined;
  return !image || (image.width ?? 2) <= 1;
};

/**
 * Whether a map of `material`'s is still a placeholder: a canvas handed out blank (a pixel wide) and painted as its
 * worker's map comes, which moves no version (`pbrCanvases` in core/textures.ts). Its material is asked every frame
 * till it's painted, so the engine is handed the map painted (`textureId`'s width in maps.ts): unasked, the village's
 * ground stayed white on a loaded PC (`lab rustcheck`'s map painted late).
 */
function awaitsPaint(material: AnyMaterial): boolean {
  return isPlaceholder(material.map) || isPlaceholder(material.alphaMap) || isPlaceholder(material.normalMap)
    || isPlaceholder(material.bumpMap) || isPlaceholder(material.roughnessMap) || isPlaceholder(material.metalnessMap)
    || isPlaceholder(material.emissiveMap);
}

/** Whether `material` is permanently looked at every frame: a look of its own whose numbers follow the game's, or a
 *  see-through kind's. (`awaitsPaint` is handled via `transientPolled` so painted materials never re-check 7 maps.) */
function polledEachFrame(material: AnyMaterial): boolean {
  const looks = (material as { kitLooks?: KitLooks }).kitLooks;
  if (looks && kitMoves(material)) return true;
  if (!looks) {
    const look = lookOf(material);
    if (look && !look.static) return true;
  }
  return !!material.seeThrough;
}

const EMPTY_PARTS: object[] = [];

/** Parts whose changes should re-check `material`: its textures plus `itemGlowUniforms` when it wears a rarity aura. */
function partsOfMaterial(material: AnyMaterial): object[] {
  const looks = (material as { kitLooks?: KitLooks }).kitLooks;
  const hasAura = !!looks && (looks.aura.value.r + looks.aura.value.g + looks.aura.value.b > 0);
  const m0 = material.map, m1 = material.alphaMap, m2 = material.normalMap, m3 = material.bumpMap,
    m4 = material.roughnessMap, m5 = material.metalnessMap, m6 = material.emissiveMap;
  if (!m0 && !m1 && !m2 && !m3 && !m4 && !m5 && !m6 && !hasAura) return EMPTY_PARTS;
  const parts: object[] = [];
  if (m0) parts.push(m0);
  if (m1) parts.push(m1);
  if (m2) parts.push(m2);
  if (m3) parts.push(m3);
  if (m4) parts.push(m4);
  if (m5) parts.push(m5);
  if (m6) parts.push(m6);
  if (hasAura) parts.push(itemGlowUniforms);
  return parts;
}

/** A geometry's attributes and its index (`geometryStamp` in draws.ts reads their versions). */
function attributesOf(geometry: Geometry): Attribute[] {
  const parts: Attribute[] = Object.values(geometry.attributes);
  if (geometry.index) parts.push(geometry.index);
  return parts;
}

/** A watch of the materials in use. */
export const watchMaterials = (): UseWatch<AnyMaterial, object> =>
  new UseWatch({ polled: polledEachFrame, transientPolled: awaitsPaint, partsOf: partsOfMaterial });

/** A watch of the geometries in use. */
export const watchGeometries = (): UseWatch<Geometry, Attribute> =>
  new UseWatch({ polled: () => false, partsOf: attributesOf });
