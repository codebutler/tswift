// Threads that call TypeScript, for tests/runtime/{cross-thread,action-callback}.test.ts.

#include <pthread.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

extern void xthread_invoke(uint64_t id, uint64_t result, const uint64_t *args, uint32_t size);

typedef struct { uint64_t id, result, args[8]; uint32_t size; atomic_bool done; } call_t;

static void *call_main(void *p) {
  call_t *call = p;
  xthread_invoke(call->id, call->result, call->args, call->size);
  atomic_store(&call->done, true);
  return NULL;
}

// Calls the function `id` from a new thread. The caller frees what this returns
// once `xthread_fixture_done` says that the call has returned.
call_t *xthread_fixture_spawn(uint64_t id, uint64_t result, const uint64_t *args, uint32_t size) {
  call_t *call = calloc(1, sizeof *call);
  call->id = id;
  call->result = result;
  call->size = size;
  memcpy(call->args, args, sizeof call->args);
  pthread_t thread;
  pthread_create(&thread, NULL, call_main, call);
  pthread_detach(thread);
  return call;
}

bool xthread_fixture_done(call_t *call) { return atomic_load(&call->done); }
void xthread_fixture_free(call_t *call) { free(call); }

// Calls a Swift `(Int) -> Void` closure from a new thread and waits for the
// call to return, which is what a SwiftUI worker firing an action does.
typedef __attribute__((swiftcall)) void (*action_t)(
    uint64_t, __attribute__((swift_context)) void *);

typedef struct { action_t fn; void *context; uint64_t arg; } action_call_t;

static void *action_main(void *p) {
  action_call_t *call = p;
  call->fn(call->arg, call->context);
  return NULL;
}

void xthread_fixture_call_action(uint64_t fn, uint64_t context, uint64_t arg) {
  action_call_t call = {(action_t)fn, (void *)context, arg};
  pthread_t thread;
  pthread_create(&thread, NULL, action_main, &call);
  pthread_join(thread, NULL);
}
