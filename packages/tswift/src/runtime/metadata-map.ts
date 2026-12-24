/**
 * A map whose keys are lists of types, by their metadata.
 *
 * Swift has one metadata for a type and never frees it, so what is known of it
 * stays true. A list of addresses joined into a string would do as a key, but
 * making the string takes longer than what is looked up with it.
 */
interface Node<T> {
  value?: T;
  next?: Map<bigint, Node<T>>;
}

export class MetadataMap<T> {
  private readonly root: Node<T> = {};

  get(types: readonly bigint[]): T | undefined {
    let node: Node<T> | undefined = this.root;
    for (const type of types) {
      node = node.next?.get(type);
      if (node === undefined) return undefined;
    }
    return node.value;
  }

  set(types: readonly bigint[], value: T): void {
    let node = this.root;
    for (const type of types) {
      const next: Map<bigint, Node<T>> = (node.next ??= new Map<bigint, Node<T>>());
      let child = next.get(type);
      if (child === undefined) next.set(type, (child = {}));
      node = child;
    }
    node.value = value;
  }
}

/** What `map` has for a key, making it if there is nothing. */
export function entry<K, V>(
  map: { get(key: K): V | undefined; set(key: K, value: V): unknown },
  key: K,
  make: () => V,
): V {
  let value = map.get(key);
  if (value === undefined) map.set(key, (value = make()));
  return value;
}
