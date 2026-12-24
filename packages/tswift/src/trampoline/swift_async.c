// Swift's `async` in both directions, for any signature: see swift_call.h for
// the frames, and runtime/swift-async.ts for the other side.
//
// An async function never returns. Its caller allocates its context, and it
// ends by tail-calling the context's `Resume` with that context, the direct
// results as arguments, and the error in the `self` register
// (`expandAsyncReturnType`, lib/IRGen/GenCall.cpp:2181). Indirect results come
// before its arguments, in ordinary registers (GenCall.cpp:2283).
#include "swift_call.h"
#include <pthread.h>
#include <stdatomic.h>
#include <stddef.h>
#include <string.h>

#define ASYNC __attribute__((swiftasynccall))
#define SELF __attribute__((swift_context))
#define CONTEXT __attribute__((swift_async_context))

#if defined(__aarch64__)
#define INTEGERS(X) X(0), X(1), X(2), X(3), X(4), X(5), X(6), X(7)
#else
#define INTEGERS(X) X(0), X(1), X(2), X(3), X(4), X(5)
#endif
#define FLOATS(X) X(0), X(1), X(2), X(3), X(4), X(5), X(6), X(7)
#define INTEGER_PARAMETER(n) uint64_t i##n
#define FLOAT_PARAMETER(n) double d##n

typedef struct context context;
typedef ASYNC void (*resume_function)(
    CONTEXT context *, uint64_t, uint64_t, uint64_t, uint64_t, double, double, double, double, SELF void *);

// `AsyncContext`, include/swift/ABI/Task.h:815.
struct context {
  context *parent;
  void *resume;
};

static uint64_t bits(double value) {
  uint64_t result;
  memcpy(&result, &value, sizeof result);
  return result;
}

static double number(uint64_t value) {
  double result;
  memcpy(&result, &value, sizeof result);
  return result;
}

static void store_results(
    uint64_t *integers, uint64_t *floats, uint64_t r0, uint64_t r1, uint64_t r2, uint64_t r3,
    double f0, double f1, double f2, double f3) {
  integers[0] = r0; integers[1] = r1; integers[2] = r2; integers[3] = r3;
  floats[0] = bits(f0); floats[1] = bits(f1); floats[2] = bits(f2); floats[3] = bits(f3);
}

// ── Calling an async function ─────────────────────────────────────────

extern void *swift_task_alloc(size_t size);
extern void swift_task_dealloc(void *pointer);
typedef struct { void *task; void *context; } task_and_context;
extern __attribute__((swiftcall)) task_and_context swift_task_create_common(
    size_t flags, void *options, const void *result_type, void *function, void *closure, size_t context_size);

// TaskCreateFlags, include/swift/ABI/MetadataValues.h: start it now; it has no
// result for others to await; and `closure` is not an object to release.
enum { ENQUEUE = 1 << 12, DISCARDING = 1 << 14, CONSUMED = 1 << 15 };

typedef struct {
  bs_call call;
  uint64_t context_size;
  uint64_t throws;
  context *task;
} async_call;

_Static_assert(offsetof(async_call, context_size) == 240, "runtime/swift-async.ts");

static _Atomic(void (*)(async_call *)) call_done;

static void call_returned(async_call *pending) {
  void (*done)(async_call *) = atomic_load(&call_done);
  if (done) done(pending);
}

static ASYNC void call_resumed(
    CONTEXT context *child, uint64_t r0, uint64_t r1, uint64_t r2, uint64_t r3,
    double f0, double f1, double f2, double f3, SELF void *error) {
  async_call *pending = (async_call *)child->parent;
  context *task = pending->task;
  swift_task_dealloc(child);
  store_results(pending->call.int_results, pending->call.float_results, r0, r1, r2, r3, f0, f1, f2, f3);
  // The register means nothing when the function cannot throw.
  pending->call.error = pending->throws ? (uint64_t)error : 0;
  call_returned(pending);
  ((resume_function)task->resume)(task, 0, 0, 0, 0, 0, 0, 0, 0, NULL);
}

// Goes to the function with everything it is passed (swift_call_*.s).
extern ASYNC void bs_async_enter(CONTEXT context *, SELF bs_call *);

// The context of the function that is called, which ends at `resume`.
static context *child_context(async_call *pending, void *resume) {
  context *child = swift_task_alloc(pending->context_size);
  child->parent = (context *)pending;
  child->resume = resume;
  return child;
}

static ASYNC void call_started(CONTEXT context *task, SELF void *closure) {
  async_call *pending = closure;
  pending->task = task;
  bs_async_enter(child_context(pending, (void *)call_resumed), &pending->call);
}

// An `AsyncFunctionPointer`: where the code is from here, and how much context
// it needs (include/swift/ABI/Executor.h).
static void find_function(async_call *pending) {
  const int32_t *pointer = (const int32_t *)pending->call.function;
  pending->call.function = (uint64_t)((const char *)pointer + pointer[0]);
  pending->context_size = (uint32_t)pointer[1];
}

// `pending` stays the caller's, and must stay in place until `done` has it.
void bs_async_call(async_call *pending) {
  find_function(pending);
  swift_task_create_common(ENQUEUE | DISCARDING | CONSUMED, NULL, NULL, (void *)call_started, pending, sizeof(context));
}

// ── An async closure written in TypeScript ────────────────────────────
//
// Its task is suspended while TypeScript runs. Swift code that TypeScript calls
// meanwhile runs in the task all the same, as it would if the closure were
// Swift: it is how a task group knows whose children it makes, and how a task
// sees that it was cancelled. So the task is resumed to make each call, and
// suspended again after it. A synchronous call is made on the JavaScript
// thread, before `bs_async_closure_call` returns (bs_task_executor.swift).

// `ContinuationAsyncContext`, include/swift/ABI/Task.h:905.
typedef struct {
  context base;
  uint64_t flags;
  uint64_t synchronization;
  void *error;
  void *result;
  uint64_t executor[2];
  void *condition;
} continuation;

// AsyncContinuationFlags, include/swift/ABI/MetadataValues.h:2993: who resumes
// it says where, and it suspends the task at once.
enum { EXECUTOR_OVERRIDE = 1 << 1, PREAWAITED = 1 << 2 };

extern __attribute__((swiftcall)) void *swift_continuation_init(continuation *, size_t flags);
extern void bs_task_executor(uint64_t *);
extern void bs_swift_call(bs_call *);
extern __attribute__((swiftcall)) void swift_continuation_resume(void *task);
extern __attribute__((swiftcall)) void *swift_task_getCurrent(void);

// What the closure's caller allocates for it. The caller waits, so whatever it
// passed, and this, stay where they are until the closure is done.
typedef struct {
  context base;
  bs_closure_frame frame;
  uint64_t id;
  const bs_method *method;
  void *task;
  // What the task is resumed for, if not to end the closure.
  bs_call *call;
  async_call *started;
  _Alignas(16) continuation waiting;
} async_closure;

_Static_assert(offsetof(async_closure, frame) == 16 && offsetof(async_closure, id) == 240, "runtime/swift-async.ts");
_Static_assert(offsetof(async_closure, method) == 248, "swift_call_*.s");
_Static_assert(sizeof(async_closure) <= BS_ASYNC_CONTEXT && BS_ASYNC_CONTEXT == 384, "the size in bs_async_closure");

// `now` runs on the JavaScript thread, `later` from any other.
static _Atomic(void (*)(async_closure *)) closure_now, closure_later;

void bs_async_set_dispatch(void (*done)(async_call *), void (*now)(async_closure *), void (*later)(async_closure *)) {
  atomic_store(&call_done, done);
  atomic_store(&closure_now, now);
  atomic_store(&closure_later, later);
}

// From here on another thread can resume the task: the caller has to return.
static void suspend(async_closure *self) {
  self->call = NULL;
  self->started = NULL;
  swift_continuation_init(&self->waiting, EXECUTOR_OVERRIDE | PREAWAITED);
}

static ASYNC void closure_call_resumed(
    CONTEXT context *child, uint64_t r0, uint64_t r1, uint64_t r2, uint64_t r3,
    double f0, double f1, double f2, double f3, SELF void *error) {
  async_call *pending = (async_call *)child->parent;
  async_closure *self = (async_closure *)pending->task;
  swift_task_dealloc(child);
  store_results(pending->call.int_results, pending->call.float_results, r0, r1, r2, r3, f0, f1, f2, f3);
  pending->call.error = pending->throws ? (uint64_t)error : 0;
  suspend(self);
  call_returned(pending);
}

static ASYNC void closure_resumed(CONTEXT continuation *waiting) {
  async_closure *self = (async_closure *)waiting->base.parent;
  if (self->call) {
    bs_swift_call(self->call);
    suspend(self);
    return;
  }
  if (self->started) {
    async_call *pending = self->started;
    pending->task = &self->base;
    bs_async_enter(child_context(pending, (void *)closure_call_resumed), &pending->call);
    return;
  }
  uint64_t *i = self->frame.int_results, *f = self->frame.float_results;
  ((resume_function)self->base.resume)(
      &self->base, i[0], i[1], i[2], i[3], number(f[0]), number(f[1]), number(f[2]), number(f[3]), (void *)self->frame.error);
}

static void started(async_closure *self) {
  self->waiting.base.parent = &self->base;
  self->waiting.base.resume = (void *)closure_resumed;
  self->task = swift_task_getCurrent();
  suspend(self);
  void (*dispatch)(async_closure *) = atomic_load(pthread_main_np() ? &closure_now : &closure_later);
  if (dispatch) dispatch(self);
}

#define SAVE_INTEGER(n) self->frame.integers[n] = i##n
#define SAVE_FLOAT(n) self->frame.floats[n] = bits(d##n)
#define SAVE(context_register)                       \
  memset(&self->frame, 0, sizeof self->frame);       \
  self->frame.context = (uint64_t)context_register;  \
  INTEGERS(SAVE_INTEGER);                            \
  FLOATS(SAVE_FLOAT)

ASYNC void bs_async_closure_entry(
    CONTEXT async_closure *self, INTEGERS(INTEGER_PARAMETER), FLOATS(FLOAT_PARAMETER), SELF void *closure) {
  SAVE(closure);
  // The payload of its context begins at 16, with the actor it is isolated to.
  self->id = ((const uint64_t *)closure)[4];
  started(self);
}

// From bs_async_method_entry (swift_call_*.s).
ASYNC void bs_async_method_started(
    CONTEXT async_closure *self, INTEGERS(INTEGER_PARAMETER), FLOATS(FLOAT_PARAMETER), SELF void *object) {
  SAVE(object);
  self->id = self->method->id;
  started(self);
}

static void resume_here(async_closure *self) {
  bs_task_executor(self->waiting.executor);
  swift_continuation_resume(self->task);
}

// The three ways to resume a closure's task. It has to be suspended: only one
// call at a time is made in it (`ClosureTask`, runtime/swift-async.ts).

void bs_async_closure_call(async_closure *self, bs_call *call) {
  self->call = call;
  resume_here(self);
}

// As `bs_async_call`, but not in a task of its own.
void bs_async_closure_start(async_closure *self, async_call *pending) {
  find_function(pending);
  self->started = pending;
  resume_here(self);
}

// TypeScript has left its result, or an error, in the frame. Whoever called the
// closure goes back to its own executor by itself.
void bs_async_closure_finish(async_closure *self) {
  self->waiting.executor[0] = self->waiting.executor[1] = 0;
  swift_continuation_resume(self->task);
}

// What an async closure's function pointer points to: an
// `AsyncFunctionPointer`, not code.
__asm__(
    ".section __TEXT,__const\n"
    ".globl _bs_async_closure\n"
    ".p2align 3\n"
    "_bs_async_closure:\n"
    ".long _bs_async_closure_entry - _bs_async_closure\n"
    ".long 384\n"
    ".text\n");
