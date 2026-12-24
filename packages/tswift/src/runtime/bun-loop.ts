/**
 * When bun's event loop has something to do, for an app that sleeps in AppKit.
 *
 * bun has no way to ask. But it waits for all of its work in one kernel queue,
 * and a queue is a file descriptor that can be watched like any other: it can be
 * read when something is in it. That covers files, sockets, processes, workers
 * and calls from other threads. Timers are not in it, as bun passes the time
 * until the next one when it waits; so what starts one is wrapped, to note when
 * it is due.
 */
import { CFunction, dlopen, FFIType, JSCallback, type Pointer, ptr } from "bun:ffi";
import { RTLD_DEFAULT, DlsymHelper } from "./dlsym-helper";

const { i32, i64, u32, u64, void: nothing } = FFIType;

/** <sys/proc_info.h>: a list of `struct proc_fdinfo`, two 32-bit words each. */
const PROC_PIDLISTFDS = 1;
const PROX_FDTYPE_KQUEUE = 5;
/** <sys/poll.h>, `struct pollfd`: a 32-bit descriptor and two 16-bit sets. */
const POLLIN = 1;
/** <dispatch/source.h>: do not let the system put a timer off to have it with
 *  others, which made one of 20 ms come 9 ms late. */
const DISPATCH_TIMER_STRICT = 1n;
const FOREVER = 0xffffffffffffffffn;
/** One wake shows the queue, unless another gets work at the same moment. */
const ROUNDS = 20;

const open = () =>
  dlopen("/usr/lib/libSystem.B.dylib", {
    proc_pidinfo: { args: [i32, i32, u64, u64, i32], returns: i32 },
    poll: { args: [u64, u32, i32], returns: i32 },
    dispatch_source_create: { args: [u64, u64, u64, u64], returns: u64 },
    dispatch_source_set_event_handler_f: { args: [u64, u64], returns: nothing },
    dispatch_source_set_timer: { args: [u64, u64, u64, u64], returns: nothing },
    dispatch_time: { args: [u64, i64], returns: u64 },
    dispatch_resume: { args: [u64], returns: nothing },
    dispatch_suspend: { args: [u64], returns: nothing },
  }).symbols;
type System = ReturnType<typeof open>;

const { sleep } = Bun;

/** Give bun's event loop a turn, without waiting in it. It takes two: the first
 *  sleep is over before bun has looked in its queue, as it is due at once. */
export async function turnBun(): Promise<void> {
  await sleep(0);
  await sleep(0);
}

/** The kernel queues this process has open. */
function queues(system: System): number[] {
  const wanted = system.proc_pidinfo(process.pid, PROC_PIDLISTFDS, 0n, 0n, 0);
  // Room for some that are opened in between.
  const list = new Int32Array(wanted / 4 + 64);
  const bytes = system.proc_pidinfo(
    process.pid,
    PROC_PIDLISTFDS,
    0n,
    BigInt(ptr(list)),
    list.byteLength,
  );
  const found: number[] = [];
  for (let i = 0; i < bytes / 4; i += 2)
    if (list[i + 1] === PROX_FDTYPE_KQUEUE) found.push(list[i]!);
  return found;
}

function canBeRead(system: System, descriptor: number): boolean {
  const request = new Int32Array([descriptor, POLLIN]);
  return system.poll(BigInt(ptr(request)), 1, 0) > 0 && request[1]! >> 16 !== 0;
}

/** The queue bun waits in here. A worker has one of its own, so it is found by
 *  what it does: it can be read after something wakes bun, and not after bun has
 *  had its turn. Null if there is none that does. */
async function bunQueue(system: System): Promise<number | null> {
  const wake = new JSCallback(() => {}, { args: [], returns: nothing, threadsafe: true });
  const callWake = CFunction({ ptr: wake.ptr!, args: [], returns: nothing });
  let left = queues(system);
  let agreed = 0;
  for (let round = 0; round < ROUNDS && left.length > 0; round++) {
    await turnBun();
    const quiet = left.filter((q) => !canBeRead(system, q));
    callWake();
    const woken = quiet.filter((q) => canBeRead(system, q));
    // bun itself can have had something to do just then: that says nothing.
    if (woken.length === 0) continue;
    left = woken;
    if (left.length === 1 && ++agreed === 2) break;
  }
  await turnBun();
  wake.close();
  return agreed === 2 ? left[0]! : null;
}

export interface Alarm {
  /** Ring as soon as bun has something to do, or in `ms` milliseconds. */
  set(ms: number): void;
  /** Whether bun's queue was found. If not, it rings only by the time. */
  readonly hearsBun: boolean;
}

/** Something that calls `ring` on the main thread, from its run loop. */
export async function makeAlarm(ring: () => void): Promise<Alarm> {
  const system = open();
  const dl = new DlsymHelper();
  const address = (name: string): bigint => dl.resolveOrThrow(RTLD_DEFAULT, name);
  const source = (type: string, handle: bigint, flags: bigint, run: () => void): bigint => {
    const made = system.dispatch_source_create(
      address(type),
      handle,
      flags,
      address("_dispatch_main_q"),
    );
    // Dispatch keeps it for the life of the process.
    const handler = new JSCallback(run, { args: [u64], returns: nothing });
    system.dispatch_source_set_event_handler_f(made, BigInt(Number(handler.ptr as Pointer)));
    return made;
  };

  const timer = source("_dispatch_source_type_timer", 0n, DISPATCH_TIMER_STRICT, ring);
  system.dispatch_resume(timer);

  const queue = await bunQueue(system);
  // Suspended when it is made, and one `resume` for each `suspend` after that.
  let listening = false;
  const work =
    queue === null
      ? null
      : source("_dispatch_source_type_read", BigInt(queue), 0n, () => {
          // It would go on for as long as there is something in the queue.
          system.dispatch_suspend(work!);
          listening = false;
          ring();
        });
  return {
    hearsBun: work !== null,
    set: (ms) => {
      const when =
        ms === Infinity ? FOREVER : system.dispatch_time(0n, BigInt(Math.ceil(ms * 1e6)));
      system.dispatch_source_set_timer(timer, when, FOREVER, 0n);
      if (work === null || listening) return;
      listening = true;
      system.dispatch_resume(work);
    },
  };
}

/** When something that was started is due, by `performance.now()`. One that is
 *  cleared stays until then: waking once for nothing is cheaper than keeping
 *  account. */
let deadlines: number[] = [];

/** Say that something is due in `ms` milliseconds. After it was started, or bun
 *  would have it due a moment later than this has. */
function note(ms: number): void {
  deadlines.push(performance.now() + ms);
}

/** What bun makes of the delay of a timer: at least one millisecond, and one also
 *  of what is no number or does not fit 32 bits. */
function timerDelay(delay: unknown): number {
  const ms = Number(delay);
  return ms >= 1 && ms < 2 ** 31 ? ms : 1;
}

/** When the next of them is due. */
export function nextDeadline(): number {
  let next = Infinity;
  for (const deadline of deadlines) if (deadline < next) next = deadline;
  return next;
}

/** Forget those that bun has run, which is all that were due when the turn began.
 *  To keep one for longer is to turn without a pause until then. */
export function forgetDeadlines(turnBegan: number): void {
  if (deadlines.length > 0) deadlines = deadlines.filter((d) => d > turnBegan);
}

/** The global function `original` with `replacement` in front of it, and all
 *  that is on it, such as what `util.promisify` looks for. */
function wrapped<F extends object>(original: F, replacement: F): F {
  return Object.defineProperties(replacement, Object.getOwnPropertyDescriptors(original));
}

let noted = false;

/** Note each timer that is started from now on. One that was started before, or
 *  through a function that somebody kept, such as an import from `node:timers`,
 *  is not. */
export function noteTimers(): void {
  if (noted) return;
  noted = true;
  const { setTimeout: timeout, setInterval: interval, setImmediate: immediate } = globalThis;
  type Callback = (this: unknown, ...args: unknown[]) => void;
  globalThis.setTimeout = wrapped(timeout, ((run: Callback, ms?: number, ...args: unknown[]) => {
    const timer = timeout(run, ms, ...args);
    note(timerDelay(ms));
    return timer;
  }) as typeof timeout);
  globalThis.setInterval = wrapped(interval, ((run: Callback, ms?: number, ...args: unknown[]) => {
    // Each time is counted from when the last one began.
    const again = function (this: unknown, ...given: unknown[]): void {
      note(timerDelay(ms));
      run.apply(this, given);
    };
    // What is no function is for bun to refuse.
    const timer = interval(typeof run === "function" ? again : run, ms, ...args);
    note(timerDelay(ms));
    return timer;
  }) as typeof interval);
  globalThis.setImmediate = wrapped(immediate, ((run: Callback, ...args: unknown[]) => {
    const made = immediate(run, ...args);
    note(0);
    return made;
  }) as typeof immediate);
  Bun.sleep = wrapped(sleep, (until: number | Date) => {
    const slept = sleep(until);
    // A date has whole milliseconds, and so has the time bun compares it with.
    note(
      until instanceof Date ? Math.max(0, until.getTime() - Date.now()) + 1 : Math.max(0, until),
    );
    return slept;
  });
}
