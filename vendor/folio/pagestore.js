// Instant Gloss canvas rendering needs no IndexedDB raster page cache.
export async function list() {
  return new Map();
}
export async function get() {
  return null;
}
export async function put() {
  return false;
}
export async function drop() {}
export async function trim() {}
