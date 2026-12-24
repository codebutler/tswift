import { hostingView } from "tswift/SwiftUI";
import type { SwiftValueHolder } from "tswift/internal/value";

/** The size SwiftUI gives a view that is offered no space. */
export function measureView(view: SwiftValueHolder): [number, number] {
  const { width, height } = hostingView(view).intrinsicContentSize;
  return [width, height];
}
