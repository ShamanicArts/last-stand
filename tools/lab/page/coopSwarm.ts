// The page side of the dense fight in lab coop. Foes and damage go through the game's own session.
import { G } from '../../../src/state';
import { hitEnemy } from '../../../src/combat/damage';
import { strikesBody } from '../../../src/combat/strikes';
import { on } from '../../../src/events';
import { LOOT } from '../../../src/data/waves';
import { spawnEnemy } from '../../../src/entities/spawner';
import { fightRole } from '../../../src/net/role';
import { inObstacle } from '../../../src/world/collision';
import { InstancedGeometry, InstancedMesh, Mesh, Vec3 } from './sceneApi';
import type { Lab } from './lab';

const [loadSimulation] = Object.values(import.meta.glob<typeof import('../../../src/entities/swarmWasm')>(
  '/src/entities/swarmWasm.ts',
));
let usedBulwark = (): boolean => false;
let savedDropChances: { elite: number; normal: number } | undefined;

const SIZE = 72;
const SAFE_LIFE = 1e6;

/** Sets up a host's dense wave and returns the spawn coordinates for comparison after it starts moving. */
export async function coopSwarmSetUp(_lab: Lab, { experimental }: { experimental: boolean }) {
  if (!G.run || G.mode !== 'run') throw new Error('swarm: the room has no run');
  if (experimental) {
    const simulation = await loadSimulation?.();
    if (!simulation) throw new Error('swarm: the worktree has no Bulwark simulation');
    usedBulwark = simulation.wasmSeparatedThisTick;
  }

  const isAuthority = fightRole() === 'host';
  G.player.place(new Vec3(isAuthority ? -2 : 2, 0, 0), Math.PI);
  G.player.stats.maxLife = G.player.life = SAFE_LIFE;
  if (!isAuthority) return null;
  if (G.run.phase !== 'fighting' || G.enemies.some((foe) => foe.alive && !foe.standIn)) {
    throw new Error('swarm: the fixture needs a fighting wave with no foes already standing');
  }

  const spots: Vec3[] = [];
  for (let z = -16; z <= 16; z += 2) {
    for (let x = -16; x <= 16; x += 2) {
      const radius = Math.hypot(x, z);
      if (radius < 5 || radius > 20 || inObstacle({ x, z }, 0.9)) continue;
      spots.push(new Vec3(x, 0, z));
    }
  }
  if (spots.length < SIZE) throw new Error('swarm: only ' + spots.length + ' clear spawn spots');
  spots.sort((a, b) => a.lengthSq() - b.lengthSq());
  // Force the drop roll in the fixture. Who gets the real rolled item still follows the game's loot rules.
  savedDropChances = { elite: LOOT.heroDropChance, normal: LOOT.killDropChance };
  LOOT.heroDropChance = 1;
  LOOT.killDropChance = 1;
  const waveNumber = G.run.wave;
  const wave = spots.slice(0, SIZE).map((spot, index) => {
    const target = index >= SIZE - 3;
    const elite = index === SIZE - 1;
    const maxLife = target ? (index === SIZE - 3 ? 200 : 2) : undefined;
    const foe = spawnEnemy('husk', spot, { wave: waveNumber, hero: elite, maxLife });
    return { id: foe.id, x: spot.x, z: spot.z };
  });
  return { wave, probe: wave[SIZE - 3].id, hostKill: wave[SIZE - 2].id, guestKill: wave[SIZE - 1].id };
}

/** Restores settings changed by this fixture, even if a check failed. */
export function coopSwarmRestore(): void {
  if (savedDropChances) {
    LOOT.heroDropChance = savedDropChances.elite;
    LOOT.killDropChance = savedDropChances.normal;
    savedDropChances = undefined;
  }
  usedBulwark = () => false;
}

/** The fight as this page holds it, including the instances packed by the last frame. */
export function coopSwarmRead() {
  const foes = G.enemies.filter((foe) => !foe.standIn);
  const bodies = G.scene.getObjectByName('swarm:husk');
  const auras = G.scene.getObjectByName('swarm:eliteAuras');
  return {
    role: fightRole(),
    phase: G.run?.phase,
    decision: document.querySelector('#decision:not(.hidden)') !== null,
    kills: G.run?.kills ?? 0,
    loot: G.run?.bag.length ?? 0,
    bulwark: usedBulwark(),
    bodies: bodies instanceof Mesh && bodies.visible && bodies.geometry instanceof InstancedGeometry
      ? bodies.geometry.instanceCount : 0,
    auras: auras instanceof InstancedMesh && auras.visible ? auras.count : 0,
    foes: foes.map((foe) => ({
      id: foe.id, alive: foe.alive, rising: foe.spawning > 0, copied: !!foe.net, elite: foe.hero,
      rigless: !foe.hasRig, x: foe.pos.x, z: foe.pos.z, life: foe.life, frozen: foe.frozen > 0,
    })),
  };
}

/** Checks the analytic shot path on a rigless copy, then deals a hit through the local player's normal damage path. */
export function coopSwarmHit(_lab: Lab, { id, freeze, aim }: { id: number; freeze: boolean; aim: boolean }) {
  const foe = G.enemies.find((enemy) => enemy.id === id && enemy.alive && !enemy.invulnerable);
  const skill = G.player.cls.skills[0];
  if (!foe || !skill) throw new Error('swarm: the requested foe is not hittable');
  let shot = null;
  if (aim) {
    const x = foe.pos.x, z = foe.pos.z, baseY = foe.obj.position.y;
    const bodyY = baseY + foe.height * 0.5, headY = baseY + foe.height * 0.9;
    const struck = { head: false };
    const body = strikesBody(foe, new Vec3(x - 2, bodyY, z), new Vec3(x + 2, bodyY, z), 0, struck);
    const bodyWasHead = struck.head;
    const head = strikesBody(foe, new Vec3(x - 2, headY, z), new Vec3(x + 2, headY, z), 0, struck);
    const miss = strikesBody(foe, new Vec3(x - 2, bodyY, z + 2), new Vec3(x + 2, bodyY, z + 2));
    shot = !foe.hasRig && body >= 0 && !bodyWasHead && head >= 0 && struck.head && miss < 0;
  }
  const amount = hitEnemy(foe, 12, { by: G.player, skill, type: 'cold', freeze: freeze ? 4 : undefined });
  return { amount, alive: foe.alive, shot };
}

/** Clears the remaining crowd through the host's ordinary damage path in one tick. */
export async function coopSwarmClear() {
  if (fightRole() !== 'host' || !G.run) throw new Error('swarm: only the fight host can clear the wave');
  const foes = G.enemies.filter((foe) => foe.alive && !foe.standIn);
  const skill = G.player.cls.skills[0];
  if (!skill) throw new Error('swarm: the host has no skill to clear the wave');
  const waveRewards = LOOT.waveRewards(G.run.wave);
  let notices = 0;
  const stop = on('lootGained', () => { notices++; });
  try {
    for (const foe of foes) hitEnemy(foe, 10000, { by: G.player, skill, unnumbered: true });
    await Promise.resolve();
    return { killed: foes.filter((foe) => !foe.alive).length, waveRewards, notices };
  } finally {
    stop();
  }
}
