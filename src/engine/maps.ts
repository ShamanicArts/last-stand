// The game's maps handed to the engine: a picture of the page's copied on the GPU, bytes for what can't be (a data
// texture, a frame written down as a tape), and a base map joined to its alpha map on the page.
import { DataTexture, RGBAFormat, SRGBColorSpace, Texture } from './api/index.ts';
import type { Core } from './core';
import { TUNE } from './globals';
import { HANDED } from './pipelinesAside';

/** A picture handed to the engine, and how many textures' entries hold it. */
interface Handed { id: number; users: number; ways: Map<string, Handed>; way: string }

interface TextureEntry { id: number; version: number; width: number; handed: Handed | null; dispose?: () => void }

/** How wide a map's picture is now. The game hands a map out on a blank canvas a pixel wide while a worker makes
 *  it, and paints it as it comes with no word to the texture (core/textures.ts `paint`: three reads a canvas at
 *  its first draw, and draws nothing before every map has come). The engine meets a map as its material is first
 *  described, which a loaded PC put before the map came: the village's ground stayed the blank's, white (from
 *  play, "village loaded with white ground"). A picture whose width has changed is handed over again. */
const widthOf = (texture: Texture): number => (texture.image as { width?: number } | null)?.width ?? 0;

/** A number that moves when `texture` would be handed over again (`Maps.textureId`): its version and its
 *  picture's width; 0 for none. */
export const mapStamp = (texture: Texture | null | undefined): number =>
  (texture ? (texture.version + 1) * 8191 + widthOf(texture) : 0);

export class Maps {
  private textures = new WeakMap<Texture, TextureEntry>();
  /** each picture handed over, by how it's read (its colour space, its flip, its width): a map's clones share their
   *  picture (`Texture.clone`, a repeat of its own), and each was copied again, 132 MB of a return's 302 MB of maps
   *  sent under its loading screen (`npm run stalls -- --scenario boot --variants writesTold`), the GPU's process
   *  copying them on its main thread and the screen standing still meanwhile */
  private handed = new WeakMap<object, Map<string, Handed>>();
  private cutOuts = new Map<string, number>();
  /** how many pictures have been handed to the engine, and the count as each id was last given (`handedAs`) */
  private given = 0;
  private givenAt = new Map<number, number>();
  private canvas2d: CanvasRenderingContext2D | null = null;
  private forgetGen = 0;

  constructor(private core: Core) {}

  /** Map `id` as it was last given: an id the engine gives again once its picture is dropped names another picture,
   *  and what's kept by its id alone (a shared material's signature, a material's own record: materials.ts) must
   *  tell the two apart. 0 stays 0. */
  handedAs(id: number): string {
    if (!TUNE.mapsAsHanded) return String(id);
    return id ? `${id}.${this.givenAt.get(id) ?? 0}` : '0';
  }

  /** Numeric generation for map `id` (0 when `id === 0` or `!TUNE.mapsAsHanded`), for zero-alloc map equality checks. */
  handedGen(id: number): number {
    return id && TUNE.mapsAsHanded ? (this.givenAt.get(id) ?? 0) : 0;
  }

  /** What's kept of the maps handed over forgotten: the next frame hands each over again. */
  forget(): void {
    this.forgetGen++;
    this.textures = new WeakMap();
    this.handed = new WeakMap();
    this.cutOuts = new Map();
  }

  /** A map's RGBA bytes, row 0 where v is 0, no larger than `MAX_MAP` a side. */
  private pixelsOf(texture: Texture): { width: number; height: number; data: Uint8Array } | null {
    const image = texture.image as {
      data?: ArrayBufferView | null; width?: number; height?: number;
    } & CanvasImageSource | null;
    if (!image) return null;
    if ((texture as DataTexture).isDataTexture) {
      const { data, width = 0, height = 0 } = image;
      if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) return null;
      if (texture.format !== RGBAFormat || data.length !== width * height * 4) return null;
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.length);
      return { width, height, data: bytes };
    }
    const sized = image as { naturalWidth?: number; naturalHeight?: number; videoWidth?: number; videoHeight?: number };
    const fullWidth = sized.naturalWidth || sized.videoWidth || image.width || 0;
    const fullHeight = sized.naturalHeight || sized.videoHeight || image.height || 0;
    if (!fullWidth || !fullHeight) return null;
    const scale = Math.min(1, this.core.mostMap / Math.max(fullWidth, fullHeight));
    const width = Math.max(1, Math.round(fullWidth * scale)), height = Math.max(1, Math.round(fullHeight * scale));
    this.canvas2d ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const context = this.canvas2d;
    if (!context) return null;
    context.canvas.width = width;
    context.canvas.height = height;
    context.save();
    // (three's `flipY` puts the picture's foot at v 0)
    if (texture.flipY) { context.translate(0, height); context.scale(1, -1); }
    try {
      context.drawImage(image as CanvasImageSource, 0, 0, width, height);
    } catch {
      context.restore();
      return null;
    }
    context.restore();
    const { data } = context.getImageData(0, 0, width, height);
    return { width, height, data: new Uint8Array(data.buffer) };
  }

  /** A map's id in the engine, handed over the first time it's met and again when its version moves on; 0: none. */
  textureId(texture: Texture | null | undefined): number {
    if (!texture) return 0;
    const core = this.core, entry = this.textures.get(texture);
    const width = widthOf(texture);
    if (entry && entry.version === texture.version && (entry.width === width || !TUNE.mapsBySize)) return entry.id;
    if (entry) this.letGo(entry);
    const srgb = texture.colorSpace === SRGBColorSpace;
    // (a picture of the page's is copied on the GPU, the engine making its smaller levels there: read back to bytes
    // through a canvas, a house's maps were 9 s of the page's time as it was first walked into, 20 s in play. A
    // frame written down as a tape needs the bytes)
    const copied = !core.tape && pictured(texture);
    // (a picture another texture handed over as it is now: the engine's copy shared)
    const ways = copied ? this.waysOf(texture.image as object) : null;
    const way = `${srgb} ${texture.flipY} ${width}`;
    const before = ways?.get(way);
    if (before && TUNE.mapsShared) {
      before.users++;
      const next: TextureEntry = { id: before.id, version: texture.version, width, handed: before, dispose: entry?.dispose };
      this.textures.set(texture, next);
      this.bindDispose(texture, next);
      return before.id;
    }
    let id = copied ? core.engine.add_texture_from(texture.image as object, srgb, texture.flipY) : 0;
    if (!id) {
      const pixels = this.pixelsOf(texture);
      id = pixels ? core.engine.add_texture(pixels.width, pixels.height, pixels.data, srgb) : 0;
      if (!pixels) core.skip('texture not readable');
    }
    if (id) {
      core.held.textures++;
      core.stats.newTextures++;
      this.givenAt.set(id, ++this.given);
      const image = texture.image as { width?: number; height?: number } | null;
      HANDED.bytes += (image?.width ?? 0) * (image?.height ?? 0) * 4;
    }
    const handed = ways && id ? { id, users: 1, ways, way } : null;
    if (handed) ways!.set(way, handed);
    const next: TextureEntry = { id, version: texture.version, width, handed, dispose: entry?.dispose };
    this.textures.set(texture, next);
    this.bindDispose(texture, next);
    core.freshViews();
    return id;
  }

  /** Releases `texture`'s engine handle (or shared ref-count) when `texture.dispose()` runs. */
  private bindDispose(texture: Texture, entry: TextureEntry): void {
    if (entry.dispose) return;
    const gen = this.forgetGen, core = this.core;
    entry.dispose = texture.onDispose(() => {
      if (this.forgetGen !== gen || core.tape) return;
      const held = this.textures.get(texture);
      if (!held) return;
      this.textures.delete(texture);
      const handed = held.handed;
      if (handed) {
        if (--handed.users > 0) {
          held.dispose?.();
          return;
        }
        if (handed.ways.get(handed.way) === handed) handed.ways.delete(handed.way);
      }
      if (held.id) {
        core.engine.drop_texture(held.id);
        core.held.textures--;
      }
      held.dispose?.();
    });
  }

  /** The ways `image` has been handed over, by how it's read. */
  private waysOf(image: object): Map<string, Handed> {
    let ways = this.handed.get(image);
    if (!ways) this.handed.set(image, (ways = new Map()));
    return ways;
  }

  /** `entry`'s map given up, as its texture's picture changed: the engine's copy no longer offered to another
   *  texture of the picture (it's the old picture: one met now hands it over afresh), and dropped once no texture
   *  holds it (a clone whose own version hasn't moved still draws with it, as it did before they were shared). */
  private letGo(entry: TextureEntry): void {
    const handed = entry.handed;
    if (handed && handed.ways.get(handed.way) === handed) handed.ways.delete(handed.way);
    if (handed && --handed.users > 0) return;
    if (!entry.id) return;
    this.core.engine.drop_texture(entry.id);
    this.core.held.textures--;
  }

  /** A base map with an alpha map's green as its alpha (three reads the two apart; the engine has one base map). */
  cutOutId(map: Texture | null, alpha: Texture): number {
    const core = this.core;
    const key = `${map?.id ?? 0}:${map?.version ?? 0}:${alpha.id}:${alpha.version}`;
    const kept = this.cutOuts.get(key);
    if (kept !== undefined) return kept;
    const cut = this.pixelsOf(alpha);
    if (!cut) { core.skip('alpha map not readable'); return this.textureId(map); }
    const data = new Uint8Array(cut.data.length).fill(255);
    const base = map ? this.pixelsOf(map) : null;
    if (base && base.width === cut.width && base.height === cut.height) data.set(base.data);
    for (let i = 0; i < data.length; i += 4) data[i + 3] = cut.data[i + 1];
    const id = core.engine.add_texture(cut.width, cut.height, data, map?.colorSpace === SRGBColorSpace);
    this.cutOuts.set(key, id);
    core.held.textures++;
    core.freshViews();
    return id;
  }
}

/** Whether a map's image is a picture the GPU copies by itself: a canvas, a bitmap, an image (not bytes, nor a
 *  a texture of data). */
function pictured(texture: Texture): boolean {
  const image = texture.image as unknown;
  if ((texture as DataTexture).isDataTexture) return false;
  if (image instanceof HTMLCanvasElement || (typeof OffscreenCanvas !== 'undefined' && image instanceof OffscreenCanvas)) {
    // (a canvas nothing has drawn on yet has no context, and the GPU's copy of one is an error the engine's wgpu
    // doesn't survive: every call after it threw, the game stopped. Asking for its context gives it one; null is a
    // canvas with a context of another kind, which copies too)
    if (!image.width || !image.height) return false;
    (image as HTMLCanvasElement).getContext('2d');
    return true;
  }
  if (image instanceof ImageBitmap) return image.width > 0 && image.height > 0;
  return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
}
