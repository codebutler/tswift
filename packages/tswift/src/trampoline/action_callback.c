/*
 * action_callback.c — every Swift `(…) -> Void` closure backed by TypeScript.
 *
 * One function serves them all. The closure's context says which TypeScript
 * function to run (`bs_callback_context.swift`; its id is at +16) and Swift's
 * reference counting keeps that function registered for exactly as long as a
 * copy of the closure exists.
 *
 * Swift's calling convention passes the arguments in the same registers as C
 * and the context in the context register, so this can be a plain `swiftcall`
 * function: integers in the first six, floating point in the first eight. The
 * TypeScript side knows the closure's argument types and reads the ones that
 * were really passed; the others hold whatever was in the register.
 *
 * On the JavaScript thread the call is direct, so its effects are visible when
 * it returns, as in Swift. SwiftUI also calls some actions from its own
 * threads. Those are queued to the event loop, and the call keeps a reference
 * to the context until TypeScript has run and released it.
 */

#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <string.h>

typedef void (*action_dispatch)(
    void *context, uint64_t deferred,
    uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t,
    uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);

extern void bs_callback_context_retain(void *context);

static _Atomic(action_dispatch) dispatch_now;
static _Atomic(action_dispatch) dispatch_later;

/* `now` must be callable on the JavaScript thread, `later` from any thread. */
void bs_action_set_dispatch(action_dispatch now, action_dispatch later) {
    atomic_store(&dispatch_now, now);
    atomic_store(&dispatch_later, later);
}

static inline uint64_t bits(double value) {
    uint64_t result;
    memcpy(&result, &value, sizeof result);
    return result;
}

__attribute__((swiftcall)) void bs_action_invoke(
    uint64_t i0, uint64_t i1, uint64_t i2, uint64_t i3, uint64_t i4, uint64_t i5,
    double d0, double d1, double d2, double d3, double d4, double d5, double d6, double d7,
    __attribute__((swift_context)) void *context) {
    int direct = pthread_main_np();
    action_dispatch dispatch = atomic_load(direct ? &dispatch_now : &dispatch_later);
    if (dispatch == NULL) return;
    if (!direct) bs_callback_context_retain(context);
    dispatch(context, !direct, i0, i1, i2, i3, i4, i5,
             bits(d0), bits(d1), bits(d2), bits(d3), bits(d4), bits(d5), bits(d6), bits(d7));
}
