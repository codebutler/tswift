// What `calls.ts` does, in Swift. See there.
import AppKit
import SwiftUI

struct Rows: View {
  var body: some View { VStack { ForEach(0..<100, id: \.self) { i in Text(verbatim: "Row \(i)").padding(4) } } }
}

/// Keeps the optimizer from leaving out what nobody uses.
@inline(never) func use<T>(_ value: T) { withExtendedLifetime(value) {} }
@inline(never) func opaque<T>(_ value: T) -> T { value }

@MainActor func measure(_ name: String, _ count: Int, _ one: () -> Void) {
  var best = Double.infinity
  let clock = ContinuousClock()
  let end = clock.now + .seconds(6)
  while clock.now < end {
    let time = clock.measure { autoreleasepool { for _ in 0..<count { one() } } }
    best = min(best, time / .microseconds(1) / Double(count))
  }
  print("\(name)\t\(String(format: "%.2f", best)) µs")
}

@main struct Main {
  @MainActor static func main() {
    measure("uppercased", 1000) { use(opaque("hello").uppercased()) }
    measure("Text.bold.padding", 200) { use(Text(verbatim: opaque("Hello")).bold().padding(8)) }
    measure("100 rows", 1) { use(NSHostingView(rootView: Rows()).fittingSize) }
  }
}
