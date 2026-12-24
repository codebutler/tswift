/**
 * Keeps generated Swift values reachable until something else owns them.
 *
 * A value built at module level may be handed to Swift much later, so by
 * default it stays for the life of the program. A view's `body` is different:
 * it runs again and again, and SwiftUI copies the result before it returns.
 * Values built inside `scopedPins` are let go when it ends, whichever
 * framework's wrappers built them.
 */
const scopes: unknown[][] = [];

/** Run `fn`, holding whatever it builds only until it returns. */
export function scopedPins<T>(fn: () => T): T {
  scopes.push([]);
  try {
    return fn();
  } finally {
    scopes.pop();
  }
}

export class ViewPins {
  #kept = new Set<unknown>();

  add(value: unknown): void {
    const scope = scopes.at(-1);
    if (scope === undefined) this.#kept.add(value);
    else scope.push(value);
  }

  /** How many values are held for the life of the program. */
  get size(): number {
    return this.#kept.size;
  }
}
