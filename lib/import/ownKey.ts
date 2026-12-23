// lib/import/ownKey.ts
//
// Per-subject answer maps are plain objects keyed by text from the file: an
// item text's typeKey, a status word, a weight unit. A key that is also an
// Object.prototype name ("constructor", "toString", "__proto__") must read as
// "no answer" until one is given, and must be stored like any other key:
//  - read with ownValue, never map[key] (which returns the prototype's value);
//  - build with withOwn / Object.fromEntries, never map[key] = value (which,
//    for "__proto__", sets the prototype instead of storing the answer).
// Pure and client-safe.

const has = (map: object, key: string): boolean => Object.prototype.hasOwnProperty.call(map, key);

/** The map's own value for the key, or undefined. */
export function ownValue<T>(map: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined {
  return map !== null && map !== undefined && has(map, key) ? map[key] : undefined;
}

/** A copy of the map with the key set (an own property, whatever the key). */
export function withOwn<T>(map: Readonly<Record<string, T>>, key: string, value: T): Record<string, T> {
  return Object.fromEntries([...Object.entries(map).filter(([k]) => k !== key), [key, value]]) as Record<string, T>;
}
