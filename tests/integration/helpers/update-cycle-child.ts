/** Changes state 40 times and reports how many updates AppKit's update cycle drove. */
import { objc } from "tswift/objc";
import { launchScenes, Text, WindowGroup } from "tswift/SwiftUI";
import { type State, View } from "tswift/internal/swiftui/view";

const symbols = (): string =>
  String(objc.NSThread.callStackSymbols.componentsJoinedByString_("\n").UTF8String);
const drivenByCycle: boolean[] = [];
let count: State<number> | undefined;

class Counter extends View {
  private readonly count = this.state(0);

  body() {
    count = this.count;
    drivenByCycle.push(symbols().includes("UpdateCycle"));
    return Text(`${this.count.value}`);
  }
}

const app = launchScenes(() => WindowGroup({ id: "main" }, () => new Counter()), { silent: true });
app.openWindow("main");
void app.run();
while (count === undefined) await Bun.sleep(5);
await Bun.sleep(200);
drivenByCycle.length = 0;
for (let i = 0; i < 40; i++) {
  count.value++;
  await Bun.sleep(20);
}
console.log(
  JSON.stringify({ updates: drivenByCycle.length, inCycle: drivenByCycle.filter(Boolean).length }),
);
process.exit(0);
