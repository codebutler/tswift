// The native side of a Swift closure whose body is a TypeScript function.
//
// `bs_closure_entry` (swift_call_*.s) saves every argument register into a
// frame and calls this; TypeScript reads its arguments out of the frame by the
// closure's type and writes its result back. One entry point therefore serves
// every closure type.
#include "swift_call.h"
#include <stddef.h>

_Static_assert(offsetof(bs_call, stack_size) == 32 && offsetof(bs_call, floats) == 104, "swift_call_*.s");
_Static_assert(offsetof(bs_call, error) == 168 && offsetof(bs_call, float_results) == 208, "swift_call_*.s");
_Static_assert(offsetof(bs_closure_frame, floats) == 88 && sizeof(bs_closure_frame) == 224, "swift_call_*.s");

void bs_check_lent(bs_closure_frame *frame, const bs_method *method);
void xthread_invoke(uint64_t id, uint64_t result, const uint64_t *args, uint32_t size);

// Of a closure, the context's payload: `[result size @16][callback id @24]`. The size is that
// of an indirect result, so that it is zeroed if TypeScript can no longer run.
void bs_closure_dispatch(bs_closure_frame *frame, const bs_method *method) {
  uint64_t arguments[8] = {(uint64_t)frame};
  if (method) {
    xthread_invoke(method->id, frame->indirect, arguments, method->lends & LENDS ? 0 : (uint32_t)method->size);
    if (method->lends & LENDS) bs_check_lent(frame, method);
    return;
  }
  const uint64_t *payload = (const uint64_t *)(frame->context + 16);
  xthread_invoke(payload[1], frame->indirect, arguments, (uint32_t)payload[0]);
}
