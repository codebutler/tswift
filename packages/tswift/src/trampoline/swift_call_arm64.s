// Calls between TypeScript and Swift, for any signature. See swift_call.h for
// the frames and runtime/swift-call.ts for how a signature fills them.

.text
.align 4

// void bs_swift_call(bs_call *call)
.global _bs_swift_call
_bs_swift_call:
    stp x29, x30, [sp, #-48]!
    mov x29, sp
    stp x19, x20, [sp, #16]
    stp x21, x22, [sp, #32]
    mov x19, x0

    // Stack arguments, copied eight bytes at a time.
    ldp x9, x10, [x19, #24]
    add x10, x10, #15
    and x10, x10, #-16
    sub sp, sp, x10
    cbz x10, 2f
1:  sub x10, x10, #8
    ldr x11, [x9, x10]
    str x11, [sp, x10]
    cbnz x10, 1b
2:
    ldp d0, d1, [x19, #104]
    ldp d2, d3, [x19, #120]
    ldp d4, d5, [x19, #136]
    ldp d6, d7, [x19, #152]
    ldr x16, [x19]
    ldr x20, [x19, #8]
    ldr x8,  [x19, #16]
    ldp x0, x1, [x19, #40]
    ldp x2, x3, [x19, #56]
    ldp x4, x5, [x19, #72]
    ldp x6, x7, [x19, #88]
    mov x21, #0
    blr x16

    str x21, [x19, #168]
    stp x0, x1, [x19, #176]
    stp x2, x3, [x19, #192]
    stp d0, d1, [x19, #208]
    stp d2, d3, [x19, #224]
    mov sp, x29
    ldp x19, x20, [sp, #16]
    ldp x21, x22, [sp, #32]
    ldp x29, x30, [sp], #48
    ret

// The end of an async function: go to `call`'s, with this one's return address
// and its context (x22) as they are.
//
// An async function takes its stack arguments off the stack itself, rounded up
// to 16 bytes, before it goes to the next (`swifttailcc`; LLVM's
// AArch64TargetLowering::DoesCalleeRestoreStack and LowerCall). So nothing here
// cleans up, and the size has to be what the callee expects.
//
// swiftasync void bs_async_enter(context *x22, bs_call *x20)
.global _bs_async_enter
_bs_async_enter:
    ldp x9, x10, [x20, #24]
    add x10, x10, #15
    and x10, x10, #-16
    sub sp, sp, x10
    cbz x10, 2f
1:  sub x10, x10, #8
    ldr x11, [x9, x10]
    str x11, [sp, x10]
    cbnz x10, 1b
2:
    ldp d0, d1, [x20, #104]
    ldp d2, d3, [x20, #120]
    ldp d4, d5, [x20, #136]
    ldp d6, d7, [x20, #152]
    ldp x0, x1, [x20, #40]
    ldp x2, x3, [x20, #56]
    ldp x4, x5, [x20, #72]
    ldp x6, x7, [x20, #88]
    ldp x16, x20, [x20]
    br x16

// The function pointer of every closure written in TypeScript.
.global _bs_closure_entry
_bs_closure_entry:
    mov x17, #0
// Goes on. A method that TypeScript overrides comes here from its place in
// method_entry.c, with its record in x17, and `self` where a closure's context is.
.global _bs_method_entry
_bs_method_entry:
    stp x29, x30, [sp, #-16]!
    mov x29, sp
    sub sp, sp, #224
    str x20, [sp, #0]
    str x8,  [sp, #8]
    add x9, x29, #16
    str x9,  [sp, #16]
    stp x0, x1, [sp, #24]
    stp x2, x3, [sp, #40]
    stp x4, x5, [sp, #56]
    stp x6, x7, [sp, #72]
    stp d0, d1, [sp, #88]
    stp d2, d3, [sp, #104]
    stp d4, d5, [sp, #120]
    stp d6, d7, [sp, #136]
    stp xzr, xzr, [sp, #152]
    stp xzr, xzr, [sp, #168]
    stp xzr, xzr, [sp, #184]
    stp xzr, xzr, [sp, #200]
    str xzr, [sp, #216]
    mov x0, sp
    mov x1, x17
    bl _bs_closure_dispatch
    ldp x0, x1, [sp, #152]
    ldp x2, x3, [sp, #168]
    ldp d0, d1, [sp, #184]
    ldp d2, d3, [sp, #200]
    ldr x9, [sp, #216]
    cmp x9, #0
    csel x21, x9, x21, ne
    mov sp, x29
    ldp x29, x30, [sp], #16
    ret

// The same for an async method: its context (x22) has a place for the record
// (`async_closure.method`, swift_async.c).
.global _bs_async_method_entry
_bs_async_method_entry:
    str x17, [x22, #248]
    b _bs_async_method_started

// The same as a closure's for an Objective-C block, which is C's first argument instead of
// being in a register of its own (objc_callback.c). It throws nothing.
.global _bs_block_entry
_bs_block_entry:
    stp x29, x30, [sp, #-16]!
    mov x29, sp
    sub sp, sp, #224
    str x0,  [sp, #0]
    str x8,  [sp, #8]
    add x9, x29, #16
    str x9,  [sp, #16]
    stp x0, x1, [sp, #24]
    stp x2, x3, [sp, #40]
    stp x4, x5, [sp, #56]
    stp x6, x7, [sp, #72]
    stp d0, d1, [sp, #88]
    stp d2, d3, [sp, #104]
    stp d4, d5, [sp, #120]
    stp d6, d7, [sp, #136]
    stp xzr, xzr, [sp, #152]
    stp xzr, xzr, [sp, #168]
    stp xzr, xzr, [sp, #184]
    stp xzr, xzr, [sp, #200]
    str xzr, [sp, #216]
    mov x0, sp
    bl _bs_block_dispatch
    ldp x0, x1, [sp, #152]
    ldp x2, x3, [sp, #168]
    ldp d0, d1, [sp, #184]
    ldp d2, d3, [sp, #200]
    mov sp, x29
    ldp x29, x30, [sp], #16
    ret
