// The foes drawn as one (Bulwark's nodes.rs, VictorZakharov/last-stand#973): a body's skinned meshes are ordinary
// meshes of the stage (`draws.ts`), each kept on its body's root's node (`userData.drawnOn`) and culled there by how
// far the body reaches (`userData.reach`), skinned by the engine from its joints' nodes. What this adds is what no
// field write tells the stage of: a slot's casting, read through its pieces' (the quality's level sets theirs), so
// each frame's casting is compared and a slot whose casting moved is drawn again. Written a record and its bones a
// frame, a wave 36's 34 foes were half the page's work a frame with their placing (`lab perf --wave 36 --profile`).
import type { Core } from './core';
import { tunable } from '../core/tuning';
import { syncAsOneShadows } from '../entities/models/bodyAsOne';
import type { Draws } from './draws';

/** whether the scene's moving parts are the engine's nodes (1) or written a record and a bone a frame (0) */
export const BODY_NODES = tunable('bodyNodes', { on: 1 });

export class Bodies {
  private bodies = 0;
  private dirty = false;

  constructor(private core: Core, _draws: Draws) {}

  /** How many bodies are drawn as one. */
  get count(): number { return this.bodies; }

  /** Syncs shadow casting on merged bodies whose state or quality changed (Node.castShadow triggers redraw directly). */
  sync(): void {
    this.bodies = syncAsOneShadows(this.dirty);
    this.dirty = false;
  }

  /** Every slot's casting forgotten (what was handed over is: the draws write every mesh again). */
  forget(): void {
    this.dirty = true;
  }

  /** What the last frame drew of the nodes: their records, their bones' floats, how many were out of view, and how
   *  many nodes the engine holds. */
  drawn(): { records: number; boneFloats: number; culled: number; nodes: number } {
    const [records, boneFloats, culled, nodes] = this.core.engine.nodes_drawn();
    return { records, boneFloats, culled, nodes };
  }
}
