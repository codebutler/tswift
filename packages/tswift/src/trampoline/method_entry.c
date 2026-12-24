// The code of the methods of Swift classes that TypeScript overrides.
//
// A class has a pointer to the code of each method, and that code is given the
// object and the arguments and nothing else: a closure has a context to say
// which it is, a method has not. So each needs code of its own, and an app
// signed with the hardened runtime can make none. What it may do is to have
// some that it was signed with at another address too. So there is a page of
// equal pieces here, each of which finds its record a page's length before
// itself, and every 512 methods get a page for records and that one after it.
#include "swift_call.h"
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdlib.h>

enum { PAGE = 16384, PIECE = 32 };
_Static_assert(sizeof(bs_method) == PIECE && offsetof(bs_method, id) == 16, "swift_async.c");

extern const char bs_method_code[];
#if defined(__aarch64__)
__asm__(
    ".text\n"
    ".p2align 14\n"
    "_bs_method_code:\n"
    ".rept 512\n"
    "    adr x17, . - 16384\n"
    "    ldr x16, [x17]\n"
    "    br x16\n"
    "    .p2align 5\n"
    ".endr\n");
#else
__asm__(
    ".text\n"
    ".p2align 12\n"
    "_bs_method_code:\n"
    ".rept 512\n"
    "1:  leaq 1b - 16384(%rip), %r11\n"
    "    jmpq *(%r11)\n"
    "    .p2align 5\n"
    ".endr\n");
#endif

extern void bs_method_entry(void), bs_async_method_entry(void);
void xthread_invoke(uint64_t id, uint64_t result, const uint64_t *args, uint32_t size);

// A place for the record of one more method, or null. Only for one thread: the
// JavaScript one. Classes are never freed, and so neither is this.
static bs_method *next_method(void) {
  static bs_method *next, *end;
  if (next == end) {
    mach_vm_address_t records = 0;
    if (mach_vm_allocate(mach_task_self(), &records, 2 * PAGE, VM_FLAGS_ANYWHERE) != KERN_SUCCESS) return NULL;
    mach_vm_address_t code = records + PAGE;
    vm_prot_t now, most;
    if (mach_vm_remap(mach_task_self(), &code, PAGE, 0, VM_FLAGS_FIXED | VM_FLAGS_OVERWRITE, mach_task_self(),
                      (mach_vm_address_t)bs_method_code, false, &now, &most, VM_INHERIT_SHARE) != KERN_SUCCESS) {
      mach_vm_deallocate(mach_task_self(), records, 2 * PAGE);
      return NULL;
    }
    next = (bs_method *)records;
    end = next + PAGE / PIECE;
  }
  return next++;
}

// What a class has to point to for a method that is the TypeScript function
// `id`: its code, or null if there is no memory for it.
void *bs_method_make(uint64_t id, uint64_t size, uint32_t lends) {
  bs_method *method = next_method();
  if (!method) return NULL;
  *method = (bs_method){.entry = (uint64_t)bs_method_entry, .size = size, .id = id, .lends = lends};
  return (char *)method + PAGE;
}

// The same for an async one, where it is an `AsyncFunctionPointer`: how far
// the code is from it, and what context it needs (include/swift/ABI/Executor.h).
void *bs_async_method_make(uint64_t id) {
  bs_method *method = next_method();
  if (!method) return NULL;
  *method = (bs_method){.entry = (uint64_t)bs_async_method_entry, .id = id};
  method->async.code = (int32_t)((char *)method + PAGE - (char *)&method->async);
  method->async.context = BS_ASYNC_CONTEXT;
  return &method->async;
}

// ── One that lends a value ────────────────────────────────────────────
//
// A coroutine that yields once: it is given four words to keep what it likes
// in, and returns how to go on, and then what it lends (`expandCoroutineResult`,
// lib/IRGen/GenCall.cpp:820). TypeScript puts there the id of the function that
// ends it, which it is told whether the caller threw.

static void lent_ended(uint64_t *kept, bool failed) {
  uint64_t arguments[8] = {failed};
  if (kept[0]) xthread_invoke(kept[0], 0, arguments, 0);
  free((void *)kept[1]);
}

// If TypeScript could not run, because the program is ending, zeros are lent.
void bs_check_lent(bs_closure_frame *frame, const bs_method *method) {
  uint64_t *kept = (uint64_t *)frame->integers[0];
  uint64_t *results = frame->int_results;
  bool failed = !results[0];
  if (failed) kept[0] = 0;
  kept[1] = failed ? (uint64_t)calloc(1, method->size + 16) : 0;
  for (int i = 1; failed && i < 4; i++) results[i] = method->lends >> i & 1 ? kept[1] : 0;
  results[0] = (uint64_t)lent_ended;
}
