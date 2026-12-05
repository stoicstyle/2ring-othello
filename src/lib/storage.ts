export function readStored<T>(
  key: string,
  fallback: T,
  valid?: (v: unknown) => boolean,
): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    return !valid || valid(v) ? v : fallback;
  } catch {
    return fallback;
  }
}
export function writeStored(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* The current game still works when browser storage is full or blocked. */
  }
}
export interface Profile {
  id: string;
  name: string;
  styleId: string;
}
