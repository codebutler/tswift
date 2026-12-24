/** The runtime that everything in a program shares, and what it keeps alive. */
import { SwiftRuntime } from ".";
import { ViewPins } from "./view-pins";

let runtime: SwiftRuntime | null = null;

export const viewPins = new ViewPins();

export function sharedRuntime(): SwiftRuntime {
  return (runtime ??= new SwiftRuntime());
}
