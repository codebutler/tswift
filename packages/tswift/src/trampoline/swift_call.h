// The register file of one Swift call, in either direction. Offsets are used by
// swift_call_{arm64,x86_64}.s and by runtime/swift-call.ts; the assertions in
// closure_entry.c keep the three in step.
#include <stdint.h>

// Calling a Swift function from TypeScript.
typedef struct {
  uint64_t function;      //   0
  uint64_t self;          //   8  x20 / r13
  uint64_t indirect;      //  16  x8  / rax
  uint64_t stack;         //  24  bytes to place at the callee's stack arguments
  uint64_t stack_size;    //  32  how many; there is room to read up to the
                          //      next multiple of 16
  uint64_t integers[8];   //  40
  uint64_t floats[8];     // 104
  uint64_t error;         // 168  x21 / r12, zero unless the callee threw
  uint64_t int_results[4];   // 176
  uint64_t float_results[4]; // 208
} bs_call;

// A Swift closure, or a method, implemented in TypeScript being called.
typedef struct {
  uint64_t context;       //   0  x20 / r13; a method's `self`
  uint64_t indirect;      //   8  x8  / rax
  uint64_t stack;         //  16  address of the caller's stack arguments
  uint64_t integers[8];   //  24
  uint64_t floats[8];     //  88
  uint64_t int_results[4];   // 152
  uint64_t float_results[4]; // 184
  uint64_t error;         // 216  zero unless TypeScript threw; only then does
                          //      x21 / r12 change, which is Swift's otherwise
} bs_closure_frame;

// A method of a Swift class that TypeScript overrides (method_entry.c).
typedef struct {
  uint64_t entry;         // where its code goes: bs_method_entry, or the async one
  uint64_t size;          // of an indirect result, or of what it lends
  uint64_t id;            // of the TypeScript function
  union {
    uint64_t lends;       // `LENDS` and the like, for one that is not async
    struct { int32_t code; uint32_t context; } async;  // its AsyncFunctionPointer
  };
} bs_method;

// How much context an async closure or method needs: `async_closure`.
#define BS_ASYNC_CONTEXT 384

// A method that lends a value: bit 0, and one for each result register that has
// the address of something.
enum { LENDS = 1 };
