// Calling Objective-C methods with variable arguments, which bun:ffi cannot.
//
// AAPCS64: x19-x28 are the caller's, and it saves those it uses.

.text
.align 4

// ─── _objc_msg_varargs_n ────────────────────────────────────────────
//
// General variadic objc_msgSend dispatcher. Replaces the earlier
// per-fixed-arg-count thunks (_1 / _2) with a single entry point that
// loads up to 6 fixed args from a buffer, then copies the variadic
// portion onto the stack per Apple's AAPCS64-Darwin variadic ABI
// (named args in registers, variadic args at sp+0..).
//
// Signature:
//   uint64_t objc_msg_varargs_n(
//       uint64_t msgSendPtr,       // x0
//       uint64_t self,             // x1
//       uint64_t sel,              // x2
//       const void* fixedArgsBuf,  // x3 — packed 8-byte slots
//       uint64_t fixedArgsCount,   // x4 — 0..6 (capped; throw if more)
//       const void* varArgsBuf,    // x5 — packed 8-byte slots
//       uint64_t varArgsByteLen    // x6 — rounded up to 16 internally
//   );
//
// Up-to-6 fixed-arg cap is far above what any real ObjC variadic API
// needs (max in tree is 2 — raise:format:). 6 leaves a 3x margin and
// fills exactly the integer-register-bank slots beyond self+sel; >6
// would spill onto the stack BEFORE the variadic portion, requiring
// a substantially more complex thunk. The JS-side wrapper validates
// the count and throws before reaching here.
.global _objc_msg_varargs_n
.align 4
_objc_msg_varargs_n:
    // Save frame + 6 callee-saved (x19..x24) we need across memcpy + call.
    // Frame layout (64 bytes, 16-byte aligned):
    //   sp+0   = saved x29
    //   sp+8   = saved x30
    //   sp+16  = saved x19
    //   sp+24  = saved x20
    //   sp+32  = saved x21
    //   sp+40  = saved x22
    //   sp+48  = saved x23
    //   sp+56  = saved x24
    stp x29, x30, [sp, #-64]!
    stp x19, x20, [sp, #16]
    stp x21, x22, [sp, #32]
    stp x23, x24, [sp, #48]
    mov x29, sp

    // Stash inputs we'll clobber before the call.
    mov x19, x0                  // msgSendPtr
    mov x20, x1                  // self
    mov x21, x2                  // sel
    mov x22, x3                  // fixedArgsBuf
    mov x23, x4                  // fixedArgsCount

    // Round varArgsByteLen up to 16 (in x24).
    add x24, x6, #15
    and x24, x24, #~15

    // Sanity caps:
    //   - varArgs ≤ 4 KiB (off the guard page)
    //   - fixedArgsCount ≤ 6 (integer-bank capacity past self+sel)
    cmp x24, #4096
    b.gt Lvarargs_n_bail
    cmp x23, #6
    b.gt Lvarargs_n_bail

    // Allocate stack for the variadic portion.
    sub sp, sp, x24

    // memcpy(sp <- varArgsBuf, x24 bytes), 8 bytes at a time.
    mov x9,  x5                  // src
    mov x10, sp                  // dst
    mov x11, x24                 // remaining
Lvarargs_n_copy:
    cbz x11, Lvarargs_n_setup
    ldr x12, [x9], #8
    str x12, [x10], #8
    sub x11, x11, #8
    b Lvarargs_n_copy

Lvarargs_n_setup:
    // Restore named args: self -> x0, sel -> x1, then fixed args
    // into x2..x7 based on count (x23).
    mov x0, x20                  // self
    mov x1, x21                  // sel
    cbz x23, Lvarargs_n_call
    ldr x2, [x22]
    cmp x23, #1
    b.eq Lvarargs_n_call
    ldr x3, [x22, #8]
    cmp x23, #2
    b.eq Lvarargs_n_call
    ldr x4, [x22, #16]
    cmp x23, #3
    b.eq Lvarargs_n_call
    ldr x5, [x22, #24]
    cmp x23, #4
    b.eq Lvarargs_n_call
    ldr x6, [x22, #32]
    cmp x23, #5
    b.eq Lvarargs_n_call
    ldr x7, [x22, #40]
Lvarargs_n_call:
    blr x19                      // result in x0

    // Pop variadic stack area.
    add sp, sp, x24

    ldp x23, x24, [sp, #48]
    ldp x21, x22, [sp, #32]
    ldp x19, x20, [sp, #16]
    ldp x29, x30, [sp], #64
    ret

Lvarargs_n_bail:
    mov x0, #0
    ldp x23, x24, [sp, #48]
    ldp x21, x22, [sp, #32]
    ldp x19, x20, [sp, #16]
    ldp x29, x30, [sp], #64
    ret
