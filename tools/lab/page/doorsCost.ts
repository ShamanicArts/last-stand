// `lab doors`' cost of a door: each style's front and back built as the village and the rooms build them
// (`src/world/door.ts`), their triangles, draws (meshes, before a place's merge joins them with its other parts in the
// same materials) and bytes on the GPU (positions, normals and uvs, unindexed as merged). Built in materials of the
// lab's own and thrown away: nothing of the game's is touched.
import { Mesh, Node, UnlitMaterial, type Geometry } from './sceneApi.ts';
import { buildDoor } from '../../../src/world/door';

/** the bytes a vertex takes on the GPU as merged: position and normal (3 floats each), uv (2) */
const VERTEX_BYTES = (3 + 3 + 2) * 4;

/** How a door is hung, as the village and the rooms hang theirs (`HOUSE_DOOR` in world/village.ts, `DOOR` in
 *  world/rooms.ts). `faces` is the older commits' way of saying which face is dressed: an A/B's other side reads it. */
const HANGS = {
  outside: { wide: 1.0, high: 1.72, leafZ: 0.03, hinge: -1, head: 0.1, frameOut: 0.2, frame: true, faces: 1 },
  inside: { wide: 1.2, high: 2.2, leafZ: -0.12, hinge: 1, frame: true, lining: 0.03, deep: 0.3, faces: 1 },
} as const;
/** the styles a front is dressed in (data/houses.ts `DoorStyle`) */
const STYLES = ['strapped', 'grilled', 'studded', 'panelled'] as const;

/** What a door built costs. */
export interface DoorCost {
  name: string;
  triangles: number;
  meshes: number;
  bytes: number;
}

/** The triangles in `geometry`. */
function trianglesOf(geometry: Geometry): number {
  const count = geometry.index ? geometry.index.count : geometry.attributes.position.count;
  return count / 3;
}

/** The meshes under `root`, their triangles and their bytes, each geometry let go after. */
function costOf(name: string, root: Node): DoorCost {
  const cost: DoorCost = { name, triangles: 0, meshes: 0, bytes: 0 };
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    const triangles = trianglesOf(mesh.geometry);
    cost.meshes++;
    cost.triangles += triangles;
    cost.bytes += triangles * 3 * VERTEX_BYTES;
    mesh.geometry.dispose();
  });
  return cost;
}

/** Each style's front and back, built and weighed. */
export function doorCosts(): DoorCost[] {
  const material = new UnlitMaterial({ color: 0x808080 });
  const mats = { frame: material, leaf: material, iron: material };
  // (the hang as either commit reads it: this one's `face` and `style`, an older one's `faces`)
  const built = (where: keyof typeof HANGS, face: string, style: string): DoorCost => {
    const hang = { ...HANGS[where], face, style } as unknown as Parameters<typeof buildDoor>[1];
    return costOf(`${where}, ${style}`, buildDoor(mats, hang, 1).group);
  };
  const costs = [
    ...STYLES.map((style) => built('outside', 'front', style)),
    ...STYLES.map((style) => built('inside', 'back', style)),
  ];
  material.dispose();
  return costs;
}
