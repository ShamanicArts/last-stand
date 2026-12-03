// Cached `document.getElementById` lookups for static HUD/screen roots, avoiding per-frame CSS selector parsing
// (`document.querySelector`) while remaining safe if a test harness ever replaces a node (`isConnected` check).

const byId = new Map<string, HTMLElement>();

/** Returns the static element with `id`, caching the reference while it remains connected to the document. */
export function cachedId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  const hit = byId.get(id);
  if (hit && hit.isConnected) return hit as T;
  const el = document.getElementById(id);
  if (el) byId.set(id, el);
  else if (hit) byId.delete(id);
  return el as T | null;
}

/** Whether the static root `#id` is currently shown (connected and without the `.hidden` class). */
export function idOpen(id: string): boolean {
  const el = cachedId(id);
  return !!el && !el.classList.contains('hidden');
}
