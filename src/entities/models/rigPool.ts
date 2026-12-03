// Fixed per-kind presentation RigPool for ECS Swarm Enemies:
// Decouples Enemy simulation state from 80-node OOP scene subtrees, cloned LitMaterials, Skeletons, and bodyAsOne
// meshes. Spawning 2,000 normal foes creates ZERO Models/Nodes; only the ~24 featured close-up foes (or foes needing
// an outline/ragdoll/toss) borrow a pre-built rig from the pool in O(1) and return it without ever calling dispose().
import { Node } from '../../engine/api/index.ts';
import { G } from '../../state';
import { buildModel } from './index';
import { readyHulls, reachOf, type Reach } from './hulls';
import { applyShadowDetail } from '../../core/quality';
import { joinCrowd, type CrowdBody } from './crowd';
import { legLength, type LegIK } from './ik';
import { ensureSwarmKind } from './swarmBank';
import type { CrowdBody as EngineCrowdBody } from '../../engine/crowd';
import type { EnemyId } from '../../data/enemies';
import type { Model } from '../../types';

const MAX_RIGS_PER_KIND = 40;

export interface PooledRig {
  readonly type: EnemyId;
  readonly model: Model;
  readonly obj: Node;
  readonly baseScale: number;
  readonly crowdBody: CrowdBody & { casts: boolean };
  posedBy: EngineCrowdBody | null | undefined;
  inUse: boolean;
}

export interface KindTemplate {
  readonly type: EnemyId;
  readonly height: number;
  readonly baseScale: number;
  readonly legLen: number;
  readonly reach: Reach;
  readonly model: Model;
  readonly swarmReady: boolean;
}

const pools = new Map<EnemyId, PooledRig[]>();
const templates = new Map<EnemyId, KindTemplate>();

function createRig(type: EnemyId, modelId: string): PooledRig {
  const model = buildModel(modelId);
  const baseScale = model.root.scale.x || 1;
  const obj = new Node();
  obj.name = `${type}:pool`;
  obj.add(model.root);
  readyHulls(model.root);
  applyShadowDetail(obj);

  const crowdBody: CrowdBody & { casts: boolean } = {
    model,
    casts: true,
    get castsShadow() { return this.casts; },
  };
  joinCrowd(crowdBody);

  model.root.visible = false;
  obj.visible = false;
  G.scene.add(obj);

  return { type, model, obj, baseScale, crowdBody, posedBy: undefined, inUse: false };
}

/** Ensures a foe kind's template metadata & GPU pose bank are baked once (builds 1 reusable pooled rig). */
export function ensureKindTemplate(type: EnemyId, modelId: string): KindTemplate {
  const existing = templates.get(type);
  if (existing) {
    // Re-attach pool nodes if scene was rebuilt/cleared.
    const list = pools.get(type);
    if (list) {
      for (let i = 0; i < list.length; i++) {
        if (list[i].obj.parent !== G.scene) G.scene.add(list[i].obj);
      }
    }
    return existing;
  }

  const first = createRig(type, modelId);
  const swarmReady = ensureSwarmKind(type, first.crowdBody);
  const reach = reachOf(first.model.root);
  const tpl: KindTemplate = {
    type,
    height: first.model.height,
    baseScale: first.baseScale,
    legLen: legLength(first.model),
    reach,
    model: first.model,
    swarmReady,
  };
  templates.set(type, tpl);
  pools.set(type, [first]);
  return tpl;
}

/** Borrows an idle live rig for `type` in O(1) (grows pool lazily up to `MAX_RIGS_PER_KIND`). */
export function borrowRig(
  type: EnemyId,
  modelId: string,
  size: number,
  x: number,
  y: number,
  z: number,
  facing: number,
): PooledRig | null {
  let list = pools.get(type);
  if (!list) {
    ensureKindTemplate(type, modelId);
    list = pools.get(type)!;
  }
  let rig: PooledRig | null = null;
  for (let i = 0; i < list.length; i++) {
    if (!list[i].inUse) {
      rig = list[i];
      break;
    }
  }
  if (!rig) {
    if (list.length >= MAX_RIGS_PER_KIND) return null;
    rig = createRig(type, modelId);
    list.push(rig);
  }
  if (rig.obj.parent !== G.scene) G.scene.add(rig.obj);
  rig.inUse = true;
  rig.crowdBody.casts = true;
  rig.model.root.scale.setScalar(rig.baseScale * size);
  rig.obj.position.set(x, y, z);
  rig.model.root.rotation.set(0, facing, 0, 'YXZ');
  const legs = rig.model.joints?.root.userData.legs as LegIK | undefined;
  legs?.reset();
  rig.model.animate({ t: 0, dt: 0, phase: 0, move: 0, action: null, hit: 0, dead: -1 });
  const u = rig.model.kit.u;
  u.uDissolve.value = 0;
  u.uFrozen.value = 0;
  u.uChar.value = 0;
  u.uHit.value = 0;
  rig.model.root.visible = true;
  rig.obj.visible = true;
  return rig;
}

/** Returns a borrowed rig to the pool in O(1) without disposing its scene nodes, skeleton, or materials. */
export function releaseRig(rig: PooledRig): void {
  if (!rig.inUse) return;
  rig.inUse = false;
  rig.crowdBody.casts = false;
  rig.model.root.visible = false;
  rig.obj.visible = false;
  rig.posedBy?.drop();
  rig.posedBy = undefined;
  const legs = rig.model.joints?.root.userData.legs as LegIK | undefined;
  legs?.reset();
  const u = rig.model.kit.u;
  u.uDissolve.value = 0;
  u.uFrozen.value = 0;
  u.uChar.value = 0;
  u.uHit.value = 0;
}

/** Releases every borrowed rig back to idle (keeps pooled rigs warm across waves/runs). */
export function releaseAllRigs(): void {
  for (const list of pools.values()) {
    for (let i = 0; i < list.length; i++) {
      const rig = list[i];
      if (rig.inUse) releaseRig(rig);
      else if (rig.obj.parent !== G.scene) G.scene.add(rig.obj);
    }
  }
}
