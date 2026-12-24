/** Lists of TypeScript values: SwiftUI's `ForEach`. */
import * as SwiftUI from "../../generated/api/SwiftUI";
import { SwiftValue } from "../value";
import { elementType, elementValue } from "./objects";
import { swift } from "./swift";
import { scopedPins } from "../runtime/view-pins";

export interface ForEachOptions<T> {
  /** What identifies an element. SwiftUI keeps a row's state with its id, and
   *  selects by it. An element's own `id`, or itself, unless given. */
  readonly id?: (element: T) => unknown;
  /** Makes an element to learn a row's type from while the list is empty. Only
   *  content that is not views needs it: see below. */
  readonly example?: () => T;
}

function ownId(element: unknown): unknown {
  return typeof element === "object" && element !== null && "id" in element ? element.id : element;
}

interface ForArrays {
  <T>(data: readonly T[], content: (element: T) => unknown): SwiftUI.ForEach;
  <T>(
    data: readonly T[],
    options: ForEachOptions<T>,
    content: (element: T) => unknown,
  ): SwiftUI.ForEach;
}

function forArray<T>(
  data: readonly T[],
  { id = ownId, example }: ForEachOptions<T>,
  build: (element: T) => unknown,
): SwiftUI.ForEach {
  const content = (element: T): unknown => {
    const made = build(element);
    return Array.isArray(made) ? swift.content(made) : made;
  };

  const ids = data.map((element) => swift.value(id(element)));
  const sample = data.length > 0 ? { element: data[0]! } : example ? { element: example() } : null;
  const type = elementType(
    ids[0]?.metadata ??
      (sample && swift.value(id(sample.element)).metadata) ??
      swift.types.nominal("Swift.Int", []),
  );
  const elements = swift.array(
    type,
    data.map((element, i) => elementValue(element, ids[i]!)),
  );

  const anyView = swift.types.nominal("SwiftUI.AnyView", []);
  const first = sample && scopedPins(() => swift.value(content(sample.element)));
  const row =
    first === null || swift.types.witness(first.metadata, "SwiftUI.View") !== 0n
      ? anyView
      : first.metadata;
  const made = swift.call("SwiftUI.ForEach", "init", [elements, content], undefined, [
    null,
    null,
    row,
  ]);
  if (!(made instanceof SwiftValue)) throw new TypeError("ForEach.init made nothing");
  return swift.take(made) as SwiftUI.ForEach;
}

/** Whether these are arguments of ours: a JavaScript array, and functions. A key
 *  path as the `id`, or a list of what Swift identifies itself, is Swift's. */
function isForArray(
  args: readonly unknown[],
): args is [
  readonly unknown[],
  ...([ForEachOptions<unknown>] | []),
  (element: unknown) => unknown,
] {
  const [data, options] = args;
  if (!Array.isArray(data) || typeof args.at(-1) !== "function") return false;
  if (args.length === 2) return true;
  if (args.length !== 3 || typeof options !== "object" || options === null) return false;
  const { id } = options as ForEachOptions<unknown>;
  return id === undefined || typeof id === "function";
}

/**
 * One `content` for each element: a value, or a list of them, as in any
 * builder.
 *
 * Swift fixes the type of a row for the whole list. Views of any type can
 * share a list; other content (map markers, table rows) has the type the first
 * element's has. An empty list of it needs an `example`, or has no type and is
 * left out.
 *
 * Anything but a JavaScript array is for Swift's own, `{ subviews }` and
 * `{ sections }`. A range or a binding to a collection throws there: nothing says
 * what type a row is.
 */
export const ForEach: ForArrays & typeof SwiftUI.ForEach = new Proxy(SwiftUI.ForEach, {
  apply(target, self, args: unknown[]) {
    if (!isForArray(args)) return Reflect.apply(target, self, args) as unknown;
    return args.length === 2 ? forArray(args[0], {}, args[1]) : forArray(...args);
  },
  // As if the original were asked, which takes anything else for a subclass.
  get: (target, name) => Reflect.get(target, name, target) as unknown,
}) as ForArrays & typeof SwiftUI.ForEach;
