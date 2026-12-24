// Calling TypeScript from any thread, and waiting for it.
//
// SwiftUI calls some closures, `ForEach`'s content among them, from threads of
// its own, and needs the result when the call returns. JavaScript runs on one
// thread. So a call from another one is put in a queue, the JavaScript thread is
// woken to run it, and the caller waits for a semaphore. That thread can be
// waiting in either of two places, so both are woken: CoreFoundation's run loop,
// by a source, and bun's event loop, by a callback that it queues. A call
// on the JavaScript thread itself runs at once: waiting there would never end.
//
// There is one dispatcher, a JavaScript callback, for all functions
// (runtime/cross-thread.ts). When it is gone, results are zeroed instead.

#include <CoreFoundation/CoreFoundation.h>
#include <dispatch/dispatch.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <string.h>

typedef struct xthread_item {
  uint64_t id;     // Which function to call.
  uint64_t result; // Where its result goes, `size` bytes, or 0.
  uint64_t args[8];
  uint32_t size;
  dispatch_semaphore_t done; // NULL for a call on the JavaScript thread.
  struct xthread_item *next;
} xthread_item;

// Has to call `xthread_complete` with the last argument, exactly once.
typedef void (*xthread_dispatcher)(
    uint64_t id, uint64_t result,
    uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t,
    uint32_t size, void *item);

static _Atomic(xthread_dispatcher) dispatcher;

// Has bun's event loop call `xthread_run_queue`, soon. Any thread can call it.
static void (*wake)(void);

// A caller waits until its item is done, so items live on their callers' stacks.
static pthread_mutex_t queue_lock = PTHREAD_MUTEX_INITIALIZER;
static xthread_item *queue_head;
static xthread_item *queue_tail;

// Made once, on the JavaScript thread, before there is a dispatcher.
static CFRunLoopSourceRef source;
static CFRunLoopRef run_loop;

void xthread_complete(void *item) {
  dispatch_semaphore_t done = ((xthread_item *)item)->done;
  if (done) dispatch_semaphore_signal(done);
}

static void zero_result(const xthread_item *item) {
  if (item->result && item->size) memset((void *)item->result, 0, item->size);
}

static void run(xthread_item *item) {
  xthread_dispatcher dispatch = atomic_load(&dispatcher);
  if (dispatch == NULL) {
    zero_result(item);
    xthread_complete(item);
    return;
  }
  const uint64_t *a = item->args;
  dispatch(item->id, item->result, a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], item->size, item);
}

void xthread_run_queue(void) {
  for (;;) {
    pthread_mutex_lock(&queue_lock);
    xthread_item *item = queue_head;
    if (item) queue_head = item->next;
    if (!queue_head) queue_tail = NULL;
    pthread_mutex_unlock(&queue_lock);
    if (!item) return;
    run(item);
  }
}

static void perform(void *info) {
  (void)info;
  xthread_run_queue();
}

// Call this on the JavaScript thread. NULL when the program is ending.
void xthread_set_dispatcher(xthread_dispatcher new_dispatcher, void (*new_wake)(void)) {
  if (!source) {
    CFRunLoopSourceContext context = {.perform = perform};
    run_loop = CFRunLoopGetCurrent();
    source = CFRunLoopSourceCreate(NULL, 0, &context);
    CFRunLoopAddSource(run_loop, source, kCFRunLoopCommonModes);
  }
  // Not while a call that has seen the old one is about to join the queue.
  pthread_mutex_lock(&queue_lock);
  atomic_store(&dispatcher, new_dispatcher);
  wake = new_wake;
  pthread_mutex_unlock(&queue_lock);
  // Nobody would run what is waiting.
  if (!new_dispatcher) xthread_run_queue();
}

// bun can end without a JavaScript `exit` event, as `bun test` does.
__attribute__((destructor)) static void forget_dispatcher(void) {
  atomic_store(&dispatcher, NULL);
}

// Call the function `id` with eight words at `args`, and wait for its result.
void xthread_invoke(uint64_t id, uint64_t result, const uint64_t *args, uint32_t size) {
  xthread_item item = {.id = id, .result = result, .size = size};
  memcpy(item.args, args, sizeof item.args);
  if (pthread_main_np()) {
    run(&item);
    return;
  }
  item.done = dispatch_semaphore_create(0);
  pthread_mutex_lock(&queue_lock);
  if (atomic_load(&dispatcher) == NULL) {
    pthread_mutex_unlock(&queue_lock);
    zero_result(&item);
    dispatch_release(item.done);
    return;
  }
  if (queue_tail) queue_tail->next = &item;
  else queue_head = &item;
  queue_tail = &item;
  // Not after the program has begun to end.
  if (wake) wake();
  pthread_mutex_unlock(&queue_lock);
  CFRunLoopSourceSignal(source);
  CFRunLoopWakeUp(run_loop);
  dispatch_semaphore_wait(item.done, DISPATCH_TIME_FOREVER);
  dispatch_release(item.done);
}
