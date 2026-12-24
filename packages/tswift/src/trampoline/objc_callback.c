// Objective-C blocks, and methods, whose body is a TypeScript function.
//
// A block here keeps the id of its function. Whoever calls it reaches
// `bs_block_entry` (swift_call_*.s), which saves every argument register into a
// frame and calls `bs_block_dispatch`; TypeScript reads its arguments out of the
// frame by the block's type, and leaves its result there (objc/callback.ts). One
// entry therefore serves all types. A method is a block too:
// `imp_implementationWithBlock` makes the one of the other.
#include "swift_call.h"
#include <Block.h>
#include <stddef.h>

void xthread_invoke(uint64_t id, uint64_t result, const uint64_t *args, uint32_t size);
void bs_callback_release_enqueue(uint64_t id);
void *objc_autorelease(void *object);
void bs_block_entry(void);
#if __x86_64__
void bs_block_entry_stret(void);
#endif

typedef struct {
  unsigned long reserved, size;
  void (*copy)(void *to, const void *from);
  void (*dispose)(const void *block);
  const char *signature;
} descriptor;

// The first five fields are any block's (Block-ABI-Apple.rst, in Clang's docs).
typedef struct {
  void *isa;
  int32_t flags, reserved;
  void (*invoke)(void);
  const descriptor *descriptor;
  uint64_t id;
  uint32_t result_size; // Of a result in memory, to zero it if TypeScript cannot run.
  uint32_t autoreleases; // It gives an object that its caller does not own.
} block;

enum { HAS_COPY_DISPOSE = 1 << 25, USE_STRET = 1 << 29, HAS_SIGNATURE = 1 << 30 };

static void copied(void *to, const void *from) { (void)to, (void)from; }

// On whatever thread had the last reference.
static void disposed(const void *self) { bs_callback_release_enqueue(((const block *)self)->id); }

static const descriptor shared = {0, sizeof(block), copied, disposed, ""};

// A block that calls the function `id`, which is reported to the release queue
// when the block is gone. The caller owns a reference. `in_memory`: the result
// is one that C returns through a pointer.
void *bs_block_create(uint64_t id, uint32_t result_size, uint32_t in_memory, uint32_t autoreleases) {
  block made = {_NSConcreteStackBlock, HAS_COPY_DISPOSE, 0, bs_block_entry, &shared, id, result_size, autoreleases};
#if __x86_64__
  // The pointer comes before the block then, and `imp_implementationWithBlock`
  // asks for the flags.
  if (in_memory) {
    made.flags |= USE_STRET | HAS_SIGNATURE;
    made.invoke = bs_block_entry_stret;
  }
#else
  (void)in_memory;
#endif
  return _Block_copy(&made);
}

void bs_block_release(const void *self) { _Block_release(self); }

void bs_block_dispatch(bs_closure_frame *frame) {
  const block *self = (const block *)frame->context;
  // The function may be what lets go of the block.
  uint32_t autoreleases = self->autoreleases;
  uint64_t arguments[8] = {(uint64_t)frame};
  xthread_invoke(self->id, frame->indirect, arguments, self->result_size);
  // TypeScript gave a reference. This is the caller's thread, whose pool it is
  // to go to.
  if (autoreleases) objc_autorelease((void *)frame->int_results[0]);
}
