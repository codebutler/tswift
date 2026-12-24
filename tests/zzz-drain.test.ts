import { test } from "bun:test";
test("drain finalizers", async () => {
  for (let i = 0; i < 3; i++) {
    Bun.gc(true);
    await new Promise((r) => setTimeout(r, 50));
  }
});
