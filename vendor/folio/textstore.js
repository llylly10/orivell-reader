// In-memory text/thumb cache for Folio's Words selection & search on Gloss articles.
const textMap = new Map();
const thumbMap = new Map();

export async function getText(id) {
  return textMap.get(id) ?? null;
}
export async function putText(id, pages) {
  textMap.set(id, pages);
}
export async function getThumbs(id) {
  return thumbMap.get(id) ?? new Map();
}
export async function putThumb(id, n, blob) {
  let m = thumbMap.get(id);
  if (!m) thumbMap.set(id, (m = new Map()));
  m.set(n, blob);
}
export async function drop(id) {
  textMap.delete(id);
  thumbMap.delete(id);
}
