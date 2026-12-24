/**
 * What a call costs. `calls.swift` does the same in Swift.
 *
 *   bun benchmarks/calls.ts
 *   swiftc -O -parse-as-library benchmarks/calls.swift -o /tmp/calls && /tmp/calls
 *
 * Each is the best of many short batches, which a busy machine disturbs least.
 */
import { asSwift } from "tswift";
import { ForEach, hostingView, Text, View, VStack } from "tswift/SwiftUI";
import { autoreleasepool } from "tswift/objc";

const ROWS = Array.from({ length: 100 }, (_, i) => i);

class Rows extends View {
  body() {
    return VStack(() => ForEach(ROWS, (i) => Text(`Row ${i}`).padding(4)));
  }
}

/** Microseconds for one, at best, once it has been running for a while. */
async function measure(name: string, count: number, one: () => void): Promise<void> {
  let best = Infinity;
  const end = performance.now() + 6000;
  while (performance.now() < end) {
    const start = performance.now();
    autoreleasepool(() => {
      for (let i = 0; i < count; i++) one();
    });
    best = Math.min(best, (performance.now() - start) / count);
    // Lets finalizers run.
    await Bun.sleep(0);
  }
  console.log(`${name}\t${(best * 1000).toFixed(2)} µs`);
}

let length = 0;
await measure("uppercased", 1000, () => {
  length += asSwift("hello").uppercased().length;
});
await measure("Text.bold.padding", 200, () => {
  Text("Hello")
    .bold()
    .padding(8);
});
await measure("100 rows", 1, () => {
  length += hostingView(new Rows()).fittingSize.height;
});
if (length === 0) throw new Error("nothing was done");
process.exit(0);
