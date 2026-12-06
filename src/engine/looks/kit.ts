// A kit material's looks under the Rust engine (the foes' and the heroes', once three's `kitNodes`): the
// dissolve (its pixels dropped by the noise, an edge glowing round the hole), frost and char over its colour, its
// glow dimmed near the camera, a rim of light at glancing angles, the char's embers and a hit's flash. Found on a
// material by its `kitLooks`, and shared by what it holds, so a kind's bodies still batch; a painted face's hair in
// another colour, a worn item's glow in its rarity's colour, the hood's shade, the fur's sway
// (entities/models/furSway.ts), and a hand's maps read triplanar (entities/models/triplanar.ts). A held blade's highlights through the eyes are held to a most (`kit.u.uShine`).
import type { LitMaterial, Material, Vec3 } from '../api/index.ts';
import { ITEM_GLOW, NEAR_GLOW, itemGlowUniforms, type KitLooks } from '../../core/materials';
import { rustLook, rustShader, type RustLook, type RustShader } from '../custom';

/** how many of the look's numbers tell two materials apart (past them: the clocks, and the glow's shape) */
const NUMBERS = 32;
/** where the look's numbers are, in floats (`m.c`, four to a vec4) */
const AT = { shade: 16, aura: 20, hairTinted: 23, hair: 24, fur: 27, lag: 28, triplanar: 31, auraClock: 32, furTime: 33, shape: 36,
  loop: 40 };
/** what each of `moved`'s numbers is, by where it starts: what a census says moved a material */
const MOVED_BY: [number, string][] = [[0, 'version'], [2, 'glow strength'], [3, 'fur clock'], [4, 'fur lag'],
  [7, 'aura'], [10, 'shade'], [14, 'hair']];
/** What moved the kit materials described again on the last frame a census was asked of (`lab perf`'s), by what
 *  moved first: the frame, and each count. */
export const KIT_MOVED = { on: false, frame: -1, by: new Map<string, number>() };

/** One more kit material moved on `frame` by its number `at` (`KIT_MOVED`). */
function countMoved(frame: number, at: number): void {
  if (!KIT_MOVED.on) return;
  if (KIT_MOVED.frame !== frame) {
    KIT_MOVED.frame = frame;
    KIT_MOVED.by.clear();
  }
  const name = [...MOVED_BY].reverse().find(([start]) => at >= start)?.[1] ?? 'other';
  KIT_MOVED.by.set(name, (KIT_MOVED.by.get(name) ?? 0) + 1);
}

/** the fur's sway on a material (entities/models/furSway.ts): its lag and its clock */
interface Fur { lag: { value: Vec3 }; time: { value: number } }

const KIT: RustShader = rustShader({
  name: 'kit',
  hooks: /* wgsl */ `
fn kit_hash(start: vec3f) -> f32 {
  var p = fract(start * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
fn kit_noise3(x: vec3f) -> f32 {
  let i = floor(x);
  var f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(kit_hash(i), kit_hash(i + vec3f(1.0, 0.0, 0.0)), f.x),
      mix(kit_hash(i + vec3f(0.0, 1.0, 0.0)), kit_hash(i + vec3f(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(kit_hash(i + vec3f(0.0, 0.0, 1.0)), kit_hash(i + vec3f(1.0, 0.0, 1.0)), f.x),
      mix(kit_hash(i + vec3f(0.0, 1.0, 1.0)), kit_hash(i + vec3f(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}

// a worn item's glow (three's auraTendrils once, line for line): tendrils of light on its surface, drifting
// up on a loop
fn aura_wrap(x: f32, per: f32) -> f32 { return x - per * floor(x / per); }
fn aura_hash(start: vec3f, per: f32) -> f32 { return kit_hash(vec3f(start.x, aura_wrap(start.y, per), start.z)); }
fn aura_noise3(x: vec3f, per: f32) -> f32 {
  let i = floor(x);
  var f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(aura_hash(i, per), aura_hash(i + vec3f(1.0, 0.0, 0.0), per), f.x),
      mix(aura_hash(i + vec3f(0.0, 1.0, 0.0), per), aura_hash(i + vec3f(1.0, 1.0, 0.0), per), f.x), f.y),
    mix(mix(aura_hash(i + vec3f(0.0, 0.0, 1.0), per), aura_hash(i + vec3f(1.0, 0.0, 1.0), per), f.x),
      mix(aura_hash(i + vec3f(0.0, 1.0, 1.0), per), aura_hash(i + vec3f(1.0, 1.0, 1.0), per), f.x), f.y), f.z);
}
fn aura_noise(p: vec3f, w: f32, per: vec2f) -> f32 {
  let s = floor(w);
  var f = fract(w);
  f = f * f * (3.0 - 2.0 * f);
  let s0 = aura_wrap(s, per.y);
  let s1 = aura_wrap(s + 1.0, per.y);
  let slice = vec3f(17.31, 7.0, 11.13);
  return mix(aura_noise3(p + slice * s0, per.x), aura_noise3(p + slice * s1, per.x), f);
}
fn aura_fbm(p: vec3f, w: f32, per: vec2f) -> f32 {
  return aura_noise(p, w, per) * 0.5 + aura_noise(p * 2.0 + 3.7, w * 2.0, per * 2.0) * 0.3
    + aura_noise(p * 4.0 + 9.1, w * 4.0, per * 4.0) * 0.2;
}
fn aura_warp(p: vec3f, w: f32, per: vec2f) -> f32 {
  return aura_noise(p, w, per) * 0.62 + aura_noise(p * 2.0 + 3.7, w * 2.0, per * 2.0) * 0.38;
}
fn aura_tendrils(at: vec3f, c: f32, shape: vec4f, looping: vec4f) -> f32 {
  let p = at * shape.xyx - vec3f(0.0, c * looping.x, 0.0);
  let w = c * looping.y;
  let per = looping.xy;
  let warped = vec2f(aura_warp(p * 0.5, w * 0.5, per * 0.5),
    aura_warp(p * 0.5 + vec3f(5.0, 1.0, 3.0), w * 0.5 + 1.0, per * 0.5));
  let tex = aura_fbm(p + vec3f(warped.x, warped.y, warped.x) * 2.2, w, per);
  let strand = smoothstep(0.0, 1.0, 1.0 - abs(tex - shape.z) / shape.w);
  return looping.z + strand * mix(0.4, 1.0, smoothstep(0.3, 0.5, warped.x));
}

fn vertex_hook(v: ptr<function, Vertex>, instance: u32) {
  // (the noise stays on the body as it bends: read where each point is at rest)
  (*v).c0 = vec4f((*v).rest, 0.0);
  (*v).c1 = vec4f((*v).rest_normal, 0.0);
  // (fur: a tuft lags the joint it rides and flutters, by the square of how far along it a point is, its uv's v)
  if (m.c[6].w > 0.5) {
    let along = (*v).uv.y / 3.0;
    let phase = dot((*v).position, vec3f(127.1, 311.7, 74.7));
    let time = m.c[8].y;
    let flutter = vec3f(sin(time * 5.1 + phase), sin(time * 4.3 + phase * 1.7) * 0.4, sin(time * 4.7 + phase * 0.6));
    (*v).position += (m.c[7].xyz + flutter * 0.0035) * along * along;
  }
}

fn surface_hook(s: ptr<function, Surface>, in: VertexOut) -> bool {
  let uv_dx = dpdx(in.uv);
  let uv_dy = dpdy(in.uv);
  // (a sculpt with no unwrapping of its own, a hand: its colour, roughness and normal maps each read flat along
  // each axis of the space it was sculpted in, blended by how squarely it faced each there; m.c[7].w tiles a
  // metre, 0 for none)
  if (m.c[7].w > 0.0) {
    var share = pow(abs(normalize(in.c1.xyz)), vec3f(4.0));
    share = share / (share.x + share.y + share.z);
    let along_x = in.c0.zy * m.c[7].w;
    let along_y = in.c0.xz * m.c[7].w;
    let along_z = in.c0.xy * m.c[7].w;
    let tinted = textureSample(t_base, samp, along_x) * share.x + textureSample(t_base, samp, along_y) * share.y
      + textureSample(t_base, samp, along_z) * share.z;
    (*s).base = m.base * in.color * tinted;
    if (m.flags.w % 2.0 > 0.5) {
      (*s).roughness = m.params.x * (textureSample(t_orm, samp, along_x).g * share.x
        + textureSample(t_orm, samp, along_y).g * share.y + textureSample(t_orm, samp, along_z).g * share.z);
    }
    if (m.flags.z > 0.5) {
      var face = normalize(in.normal);
      if (dot(face, g.cam_pos.xyz - in.world) < 0.0) { face = -face; }
      (*s).normal = normalize(
        mapped_normal(face, in.world, along_x, textureSample(t_normal, samp, along_x).xyz) * share.x
        + mapped_normal(face, in.world, along_y, textureSample(t_normal, samp, along_y).xyz) * share.y
        + mapped_normal(face, in.world, along_z, textureSample(t_normal, samp, along_z).xyz) * share.z);
    }
  }
  // (the kit's own, its thing's alone: ownNumbers.ts)
  let dissolve = in.own0.x;
  let frozen = in.own0.y;
  let char = in.own0.z;
  let hit = in.own0.w;
  let at = in.c0.xyz;
  var dn = 0.0;
  if (max(dissolve, char) > 0.0) { dn = kit_noise3(at * 7.0) * 0.65 + kit_noise3(at * 19.0) * 0.35; }
  if (dissolve > 0.0 && dn < dissolve) { return false; }
  // (a painted face's hair in another colour: read t_orm only for painted faces, skipping a fetch on 99% of kit pixels)
  if (m.c[5].w > 0.5) {
    let hair_share = textureSampleGrad(t_orm, samp, in.uv, uv_dx, uv_dy).b * 4.0;
    let painted = pow(max((*s).base.rgb, vec3f(0.0)), vec3f(1.0 / 2.2)) + m.c[6].xyz * hair_share;
    (*s).base = vec4f(pow(max(painted, vec3f(0.0)), vec3f(2.2)), (*s).base.a);
  }
  if (frozen > 0.0) {
    (*s).base = vec4f(mix((*s).base.rgb, vec3f(0.55, 0.8, 1.0), frozen * 0.75), (*s).base.a);
  }
  if (char > 0.0) {
    (*s).base = vec4f(mix((*s).base.rgb, vec3f(0.045, 0.035, 0.03), char * 0.9), (*s).base.a);
  }
  var edge = 0.0;
  if (dissolve > 0.0) { edge = 1.0 - smoothstep(dissolve, dissolve + 0.09, dn); }
  let rim_col = m.c[2].rgb;
  var rim_term = vec3f(0.0);
  if (rim_col.r + rim_col.g + rim_col.b > 0.0) {
    let facing = clamp(dot((*s).normal, normalize(g.cam_pos.xyz - in.world)), 0.0, 1.0);
    let f = 1.0 - facing;
    rim_term = rim_col * (f * f * f);
  }
  var near = 1.0;
  if (m.c[1].x > 0.0 || char > 0.0 || hit > 0.0) {
    near = clamp(pow(in.depth / ${NEAR_GLOW.ref.toFixed(1)}, ${NEAR_GLOW.pow.toFixed(2)}), ${NEAR_GLOW.min.toFixed(2)}, 1.0);
  }
  (*s).emissive = ((*s).emissive * mix(1.0, near, m.c[1].x) + rim_term + in.own1.rgb * edge * 3.0
      + vec3f(0.25, 0.55, 0.9) * frozen * 0.35) * (1.0 - 0.7 * char)
    + vec3f(1.0, 0.32, 0.06) * char * smoothstep(0.6, 0.78, dn) * 1.6 * near
    + vec3f(1.0, 0.9, 0.85) * hit * 0.45 * near;
  // (the most a highlight on it gives: a blade held before the eyes)
  (*s).shine_most = in.own1.w;
  // (a worn item's glow in its rarity's colour, black for none)
  let aura = m.c[5].xyz;
  if (aura.r + aura.g + aura.b > 0.0) {
    // (its clock the frame's time over its cycle: every glow at one moment, none of them described again for it)
    (*s).emissive += aura * m.c[10].w * aura_tendrils(at, fract(g.cam_pos.w * m.c[8].x), m.c[9], m.c[10]);
  }
  // (in a hood's shade, all its light dimmed: x how deep, y where up the mesh it's full, z where it's gone, w how
  // much more aside)
  let shade = m.c[4];
  if (shade.x > 0.0) {
    (*s).shade *= 1.0 - shade.x * clamp(smoothstep(shade.z, shade.y, at.y) + shade.w * abs(at.x), 0.0, 1.0);
  }
  return true;
}
`,
});

function kitLook(kit: KitLooks, material: LitMaterial): RustLook {
  // (what the material showed by when it was last described: what the game changes on the material itself. The
  // kit's own numbers aren't the material's: they're its thing's, `ownNumbers.ts`)
  const was = new Float64Array(17).fill(NaN);
  const now = new Float64Array(17);
  // (a copy of a fur's material holds a copy of its numbers, which nothing moves: three copies `userData` as JSON)
  const fur = (): Fur | undefined => {
    const sway = material.userData.fur as Fur | undefined;
    return (sway?.lag?.value as { isVector3?: boolean } | undefined)?.isVector3 ? sway : undefined;
  };
  const glows = (): boolean => kit.aura.value.r + kit.aura.value.g + kit.aura.value.b > 0;
  return {
    shader: KIT,
    casts: true,
    shared: NUMBERS,
    numbersUsed: AT.loop + 4,
    moved(frame) {
      // (its opacity, flags and colours by its version alone: each moves it as it changes)
      now[0] = material.version;
      now[1] = 0;
      now[2] = itemGlowUniforms.version;
      const sway = fur();
      now[3] = sway ? sway.time.value : 0;
      if (sway) {
        const lag = sway.lag.value;
        now[4] = lag.x; now[5] = lag.y; now[6] = lag.z;
      }
      const aura = kit.aura.value;
      now[7] = aura.r; now[8] = aura.g; now[9] = aura.b;
      const shade = kit.shade.value;
      now[10] = shade.x; now[11] = shade.y; now[12] = shade.z; now[13] = shade.w;
      const hair = kit.hair.value;
      now[14] = hair.x; now[15] = hair.y; now[16] = hair.z;
      let first = -1;
      for (let at = 0; at < now.length; at++) {
        if (now[at] !== was[at]) {
          was[at] = now[at];
          if (first < 0) first = at;
        }
      }
      if (first >= 0) countMoved(frame, first);
      return first >= 0;
    },
    numbers(out) {
      // (the dissolve, frost, char, flash, edge and shine are its thing's, not the material's: `ownNumbers.ts`)
      out.fill(0, 0, 4);
      out[4] = kit.near.value;
      out[5] = 0;
      kit.rim.value.toArray(out, 8);
      out.fill(0, 12, 15);
      kit.shade.value.toArray(out, AT.shade);
      kit.aura.value.toArray(out, AT.aura);
      out[AT.hairTinted] = kit.hairTinted ? 1 : 0;
      kit.hair.value.toArray(out, AT.hair);
      const sway = fur();
      out[AT.fur] = sway ? 1 : 0;
      if (sway) sway.lag.value.toArray(out, AT.lag);
      else out.fill(0, AT.lag, AT.lag + 3);
      const tile = material.userData.triplanar as number | undefined;
      out[AT.triplanar] = tile ? 1 / tile : 0;
      out[AT.auraClock] = glows() ? 1 / ITEM_GLOW.cycle : 0;
      out[AT.furTime] = sway ? sway.time.value : 0;
      itemGlowUniforms.shape.value.toArray(out, AT.shape);
      itemGlowUniforms.loop.value.toArray(out, AT.loop);
    },
  };
}

/** A kit material's look, made the first time it's asked for; none for a material that isn't a kit's. */
export function kitLookOf(material: Material): RustLook | undefined {
  const kit = (material as { kitLooks?: KitLooks }).kitLooks;
  if (!kit) return undefined;
  const look = kitLook(kit, material as LitMaterial);
  rustLook(material, look);
  return look;
}
