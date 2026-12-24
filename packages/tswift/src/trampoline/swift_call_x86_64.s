// Calls between TypeScript and Swift, for any signature. See swift_call.h for
// the frames and runtime/swift-call.ts for how a signature fills them.
//
// swiftcc on x86_64: arguments rdi rsi rdx rcx r8 r9 and xmm0-7, indirect
// result rax, self/context r13, error r12, results rax rdx rcx r8 and xmm0-3.

.text
.align 4

// void bs_swift_call(bs_call *call)
.globl _bs_swift_call
_bs_swift_call:
    pushq %rbp
    movq  %rsp, %rbp
    pushq %rbx
    pushq %r12
    pushq %r13
    pushq %r14
    movq  %rdi, %rbx

    movq  24(%rbx), %r10
    movq  32(%rbx), %r11
    addq  $15, %r11
    andq  $-16, %r11
    subq  %r11, %rsp
1:  testq %r11, %r11
    je    2f
    subq  $8, %r11
    movq  (%r10,%r11), %rax
    movq  %rax, (%rsp,%r11)
    jmp   1b
2:
    movsd 104(%rbx), %xmm0
    movsd 112(%rbx), %xmm1
    movsd 120(%rbx), %xmm2
    movsd 128(%rbx), %xmm3
    movsd 136(%rbx), %xmm4
    movsd 144(%rbx), %xmm5
    movsd 152(%rbx), %xmm6
    movsd 160(%rbx), %xmm7
    movq  8(%rbx), %r13
    movq  16(%rbx), %rax
    movq  40(%rbx), %rdi
    movq  48(%rbx), %rsi
    movq  56(%rbx), %rdx
    movq  64(%rbx), %rcx
    movq  72(%rbx), %r8
    movq  80(%rbx), %r9
    xorq  %r12, %r12
    callq *(%rbx)

    movq  %r12, 168(%rbx)
    movq  %rax, 176(%rbx)
    movq  %rdx, 184(%rbx)
    movq  %rcx, 192(%rbx)
    movq  %r8,  200(%rbx)
    movsd %xmm0, 208(%rbx)
    movsd %xmm1, 216(%rbx)
    movsd %xmm2, 224(%rbx)
    movsd %xmm3, 232(%rbx)
    leaq  -32(%rbp), %rsp
    popq  %r14
    popq  %r13
    popq  %r12
    popq  %rbx
    popq  %rbp
    retq

// The end of an async function: go to `call`'s, with this one's return address
// and its context (r14) as they are.
//
// An async function takes its stack arguments off the stack itself, moving the
// return address up over them, before it goes to the next. Their space is
// always 8 more than a multiple of 16, so that much is there without any
// (`swifttailcc`; LLVM's X86TargetLowering::GetAlignedArgumentStackSize), and
// the stack moves by what is needed beyond it.
//
// swiftasync void bs_async_enter(context *r14, bs_call *r13)
.globl _bs_async_enter
_bs_async_enter:
    movq  24(%r13), %r10
    movq  32(%r13), %r11
    movq  (%rsp), %rdi
    leaq  23(%r11), %rsi
    andq  $-16, %rsi
    subq  $16, %rsi
    subq  %rsi, %rsp
    movq  %rdi, (%rsp)
1:  testq %r11, %r11
    je    2f
    subq  $8, %r11
    movq  (%r10,%r11), %rdi
    movq  %rdi, 8(%rsp,%r11)
    jmp   1b
2:
    movsd 104(%r13), %xmm0
    movsd 112(%r13), %xmm1
    movsd 120(%r13), %xmm2
    movsd 128(%r13), %xmm3
    movsd 136(%r13), %xmm4
    movsd 144(%r13), %xmm5
    movsd 152(%r13), %xmm6
    movsd 160(%r13), %xmm7
    movq  40(%r13), %rdi
    movq  48(%r13), %rsi
    movq  56(%r13), %rdx
    movq  64(%r13), %rcx
    movq  72(%r13), %r8
    movq  80(%r13), %r9
    movq  0(%r13), %rax
    movq  8(%r13), %r13
    jmpq  *%rax

// The function pointer of every closure written in TypeScript.
.globl _bs_closure_entry
_bs_closure_entry:
    xorl %r11d, %r11d
// Goes on. A method that TypeScript overrides comes here from its place in
// method_entry.c, with its record in r11, and `self` where a closure's context is.
.globl _bs_method_entry
_bs_method_entry:
    pushq %rbp
    movq  %rsp, %rbp
    subq  $224, %rsp
    movq  %r13, 0(%rsp)
    movq  %rax, 8(%rsp)
    leaq  16(%rbp), %r10
    movq  %r10, 16(%rsp)
    movq  %rdi, 24(%rsp)
    movq  %rsi, 32(%rsp)
    movq  %rdx, 40(%rsp)
    movq  %rcx, 48(%rsp)
    movq  %r8,  56(%rsp)
    movq  %r9,  64(%rsp)
    movq  $0,   72(%rsp)
    movq  $0,   80(%rsp)
    movsd %xmm0, 88(%rsp)
    movsd %xmm1, 96(%rsp)
    movsd %xmm2, 104(%rsp)
    movsd %xmm3, 112(%rsp)
    movsd %xmm4, 120(%rsp)
    movsd %xmm5, 128(%rsp)
    movsd %xmm6, 136(%rsp)
    movsd %xmm7, 144(%rsp)
    movq  $0, 152(%rsp)
    movq  $0, 160(%rsp)
    movq  $0, 168(%rsp)
    movq  $0, 176(%rsp)
    movq  $0, 184(%rsp)
    movq  $0, 192(%rsp)
    movq  $0, 200(%rsp)
    movq  $0, 208(%rsp)
    movq  $0, 216(%rsp)
    movq  %rsp, %rdi
    movq  %r11, %rsi
    callq _bs_closure_dispatch
    movq  152(%rsp), %rax
    movq  160(%rsp), %rdx
    movq  168(%rsp), %rcx
    movq  176(%rsp), %r8
    movsd 184(%rsp), %xmm0
    movsd 192(%rsp), %xmm1
    movsd 200(%rsp), %xmm2
    movsd 208(%rsp), %xmm3
    movq  216(%rsp), %r10
    testq %r10, %r10
    cmovneq %r10, %r12
    movq  %rbp, %rsp
    popq  %rbp
    retq

// The same for an async method: its context (r14) has a place for the record
// (`async_closure.method`, swift_async.c).
.globl _bs_async_method_entry
_bs_async_method_entry:
    movq %r11, 248(%r14)
    jmp  _bs_async_method_started

// The same as a closure's for an Objective-C block, which is C's first argument instead of
// being in a register of its own (objc_callback.c). It throws nothing.
.globl _bs_block_entry
_bs_block_entry:
    pushq %rbp
    movq  %rsp, %rbp
    subq  $224, %rsp
    movq  %rdi, 0(%rsp)
    movq  %rax, 8(%rsp)
    leaq  16(%rbp), %r10
    movq  %r10, 16(%rsp)
    movq  %rdi, 24(%rsp)
    movq  %rsi, 32(%rsp)
    movq  %rdx, 40(%rsp)
    movq  %rcx, 48(%rsp)
    movq  %r8,  56(%rsp)
    movq  %r9,  64(%rsp)
    movq  $0,   72(%rsp)
    movq  $0,   80(%rsp)
    movsd %xmm0, 88(%rsp)
    movsd %xmm1, 96(%rsp)
    movsd %xmm2, 104(%rsp)
    movsd %xmm3, 112(%rsp)
    movsd %xmm4, 120(%rsp)
    movsd %xmm5, 128(%rsp)
    movsd %xmm6, 136(%rsp)
    movsd %xmm7, 144(%rsp)
    movq  $0, 152(%rsp)
    movq  $0, 160(%rsp)
    movq  $0, 168(%rsp)
    movq  $0, 176(%rsp)
    movq  $0, 184(%rsp)
    movq  $0, 192(%rsp)
    movq  $0, 200(%rsp)
    movq  $0, 208(%rsp)
    movq  $0, 216(%rsp)
    movq  %rsp, %rdi
    callq _bs_block_dispatch
    movq  152(%rsp), %rax
    movq  160(%rsp), %rdx
    movq  168(%rsp), %rcx
    movq  176(%rsp), %r8
    movsd 184(%rsp), %xmm0
    movsd 192(%rsp), %xmm1
    movsd 200(%rsp), %xmm2
    movsd 208(%rsp), %xmm3
    movq  %rbp, %rsp
    popq  %rbp
    retq

// And for one whose result C returns in memory: its address is the first
// argument, then comes the block, and the address is given back in rax.
.globl _bs_block_entry_stret
_bs_block_entry_stret:
    pushq %rbp
    movq  %rsp, %rbp
    subq  $224, %rsp
    movq  %rsi, 0(%rsp)
    movq  %rdi, 8(%rsp)
    leaq  16(%rbp), %r10
    movq  %r10, 16(%rsp)
    movq  %rdi, 24(%rsp)
    movq  %rsi, 32(%rsp)
    movq  %rdx, 40(%rsp)
    movq  %rcx, 48(%rsp)
    movq  %r8,  56(%rsp)
    movq  %r9,  64(%rsp)
    movq  $0,   72(%rsp)
    movq  $0,   80(%rsp)
    movsd %xmm0, 88(%rsp)
    movsd %xmm1, 96(%rsp)
    movsd %xmm2, 104(%rsp)
    movsd %xmm3, 112(%rsp)
    movsd %xmm4, 120(%rsp)
    movsd %xmm5, 128(%rsp)
    movsd %xmm6, 136(%rsp)
    movsd %xmm7, 144(%rsp)
    movq  $0, 152(%rsp)
    movq  $0, 160(%rsp)
    movq  $0, 168(%rsp)
    movq  $0, 176(%rsp)
    movq  $0, 184(%rsp)
    movq  $0, 192(%rsp)
    movq  $0, 200(%rsp)
    movq  $0, 208(%rsp)
    movq  $0, 216(%rsp)
    movq  %rsp, %rdi
    callq _bs_block_dispatch
    movq  152(%rsp), %rax
    movq  160(%rsp), %rdx
    movq  168(%rsp), %rcx
    movq  176(%rsp), %r8
    movsd 184(%rsp), %xmm0
    movsd 192(%rsp), %xmm1
    movsd 200(%rsp), %xmm2
    movsd 208(%rsp), %xmm3
    movq  %rbp, %rsp
    popq  %rbp
    retq
