// What a record's shader reads of its one thing alone (Bulwark's plan.rs `OWN`, its nodes' own numbers): a kit's
// dissolve, frost, char, hit flash, its dissolve's edge and its highlights' most. A foe's every piece shares its
// kit, and a kind's every foe its materials: with these in the materials' numbers, each flash and fade described
// every one of the foe's materials again and drew the foe apart from its kind (wave 36 at a slowed CPU: a third of
// the render, `lab perf --wave 36 --throttle 4 --profile=render`). Now a kit's numbers are written once a frame
// on each node its records are drawn on, eight floats, and the materials stand still.
import type { KitLooks } from '../core/materials';
import type { AnyMaterial } from './materials';
import type { Core } from './core';
import { lookOf } from './custom';

/** where a record's own numbers begin, and how many (plan.rs `OWN`, `OWN_FLOATS`) */
export const OWN = 24;
export const OWN_FLOATS = 8;

/** A kit's own numbers, which its every material shows (`createKit` in core/materials.ts). */
export type KitNumbers = KitLooks['u'];

/** The kit `material` shows, if any. */
export function kitOf(material: AnyMaterial): KitNumbers | null {
  return (material as { kitLooks?: KitLooks }).kitLooks?.u ?? null;
}

/** `kit`'s own numbers written into `into` at `at`, as the kit look's shader reads them (`looks/kit.ts`). */
export function writeKit(kit: KitNumbers | null, into: Float32Array, at: number): void {
  if (!kit) {
    into.fill(0, at, at + OWN_FLOATS);
    return;
  }
  into[at] = kit.uDissolve.value;
  into[at + 1] = kit.uFrozen.value;
  into[at + 2] = kit.uChar.value;
  into[at + 3] = kit.uHit.value;
  const edge = kit.uEdge.value;
  into[at + 4] = edge.r;
  into[at + 5] = edge.g;
  into[at + 6] = edge.b;
  into[at + 7] = kit.uShine.value;
}

/** What writes a thing's own numbers at `at` of `into`: its kit's, or its look's (`RustLook.own`). */
export type OwnWriter = (into: Float32Array, at: number) => void;

/** each kit's writer, made once */
const kitWriters = new WeakMap<KitNumbers, OwnWriter>();

/** What writes `material`'s thing's own numbers: its kit's, or its look's; none where it has neither. */
export function ownWriterOf(material: AnyMaterial): OwnWriter | null {
  const kit = kitOf(material);
  if (kit) {
    let writer = kitWriters.get(kit);
    if (!writer) {
      writer = (into, at) => writeKit(kit, into, at);
      kitWriters.set(kit, writer);
    }
    return writer;
  }
  const look = lookOf(material);
  return look?.own ? (into, at) => look.own!(into, at) : null;
}

/** The nodes whose records show a kit or custom own-numbers writer, stored in dense parallel arrays for zero-alloc
 *  monomorphic per-frame writes into WASM memory. */
export class OwnNumbers {
  private readonly indexByNode = new Map<number, number>();
  private readonly nodes: number[] = [];
  private readonly kits: (KitNumbers | null)[] = [];
  private readonly customs: (OwnWriter | null)[] = [];
  private readonly holders: number[] = [];
  /** 1 when the node's 8 floats in WASM memory are known to be all-zero (skips redundant writes on idle foes). */
  private readonly wasZero: number[] = [];
  private maxNode = -1;
  private view = new Float32Array(0);

  constructor(private core: Core) {}

  /** `kit`'s numbers shown on the records drawn on node `node` from now on (inlined without closure indirection). */
  holdKit(node: number, kit: KitNumbers): void {
    const idx = this.indexByNode.get(node);
    if (idx !== undefined) {
      this.kits[idx] = kit;
      this.customs[idx] = null;
      this.holders[idx]++;
      this.wasZero[idx] = 0;
      return;
    }
    const at = this.nodes.length;
    this.indexByNode.set(node, at);
    this.nodes.push(node);
    this.kits.push(kit);
    this.customs.push(null);
    this.holders.push(1);
    this.wasZero.push(0);
    if (node > this.maxNode) this.maxNode = node;
  }

  /** `writer`'s numbers shown on the records drawn on node `node` from now on. */
  hold(node: number, writer: OwnWriter): void {
    const idx = this.indexByNode.get(node);
    if (idx !== undefined) {
      this.kits[idx] = null;
      this.customs[idx] = writer;
      this.holders[idx]++;
      this.wasZero[idx] = 0;
      return;
    }
    const at = this.nodes.length;
    this.indexByNode.set(node, at);
    this.nodes.push(node);
    this.kits.push(null);
    this.customs.push(writer);
    this.holders.push(1);
    this.wasZero.push(0);
    if (node > this.maxNode) this.maxNode = node;
  }

  /** One of the meshes that held a kit on `node` let go of it; the node's numbers cleared once none holds it. */
  release(node: number): void {
    const idx = this.indexByNode.get(node);
    if (idx === undefined || --this.holders[idx] > 0) return;
    this.indexByNode.delete(node);
    const last = this.nodes.length - 1;
    if (idx !== last) {
      const movedNode = this.nodes[last];
      this.nodes[idx] = movedNode;
      this.kits[idx] = this.kits[last];
      this.customs[idx] = this.customs[last];
      this.holders[idx] = this.holders[last];
      this.wasZero[idx] = this.wasZero[last];
      this.indexByNode.set(movedNode, idx);
    }
    this.nodes.pop();
    this.kits.pop();
    this.customs.pop();
    this.holders.pop();
    this.wasZero.pop();
    if (node === this.maxNode) {
      let most = -1;
      const nodes = this.nodes;
      for (let i = 0; i < nodes.length; i++) if (nodes[i] > most) most = nodes[i];
      this.maxNode = most;
    }
    const view = this.viewFor(node);
    view.fill(0, node * OWN_FLOATS, (node + 1) * OWN_FLOATS);
  }

  /** Every held node's numbers written as its kit or look stands now. */
  write(): void {
    const count = this.nodes.length;
    if (count === 0 || this.maxNode < 0) return;
    const view = this.viewFor(this.maxNode);
    const nodes = this.nodes;
    const kits = this.kits;
    const customs = this.customs;
    const wasZero = this.wasZero;
    for (let i = 0; i < count; i++) {
      const at = nodes[i] * OWN_FLOATS;
      const kit = kits[i];
      if (kit) {
        const dissolve = kit.uDissolve.value;
        const frozen = kit.uFrozen.value;
        const char = kit.uChar.value;
        const hit = kit.uHit.value;
        const shine = kit.uShine.value;
        if (dissolve === 0 && frozen === 0 && char === 0 && hit === 0 && shine === 0) {
          if (wasZero[i]) continue;
          view[at] = 0;
          view[at + 1] = 0;
          view[at + 2] = 0;
          view[at + 3] = 0;
          view[at + 4] = 0;
          view[at + 5] = 0;
          view[at + 6] = 0;
          view[at + 7] = 0;
          wasZero[i] = 1;
          continue;
        }
        wasZero[i] = 0;
        view[at] = dissolve;
        view[at + 1] = frozen;
        view[at + 2] = char;
        view[at + 3] = hit;
        const edge = kit.uEdge.value;
        view[at + 4] = edge.r;
        view[at + 5] = edge.g;
        view[at + 6] = edge.b;
        view[at + 7] = shine;
      } else {
        customs[i]!(view, at);
      }
    }
  }

  /** The engine's nodes' own numbers, viewed with room for node `node`: adding nodes or growing memory moves them. */
  private viewFor(node: number): Float32Array {
    const engine = this.core.engine, memory = this.core.memory;
    const at = engine.node_own(), length = (node + 1) * OWN_FLOATS;
    const view = this.view;
    if (view.buffer !== memory || view.byteOffset !== at || view.length < length) {
      this.view = new Float32Array(memory, at, length);
    }
    return this.view;
  }
}
