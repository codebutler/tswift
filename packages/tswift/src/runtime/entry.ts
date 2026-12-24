/** When native code calls into JavaScript. What runs then can start something
 *  that only bun's event loop finishes, a promise for one, so whoever holds that
 *  loop up has to know. */
let listener: (() => void) | null = null;

/** Every callback that native code can call says this first. */
export function entered(): void {
  listener?.();
}

/** Call `run` each time. There is one listener: the app's loop. */
export function onEntry(run: () => void): void {
  listener = run;
}
