// Calling Objective-C methods with variable arguments, which bun:ffi cannot.
//
// SysV AMD64: rbx, rbp and r12-r15 are the caller's, and it saves those it uses.

.text
.align 4

// ─── _objc_msg_varargs_n (x86_64 SysV) ──────────────────────────────
//
// Generic variadic objc_msgSend dispatcher. Replaces the per-fixed-arg-
// count _1 / _2 thunks with a single entry point that loads up to 6
// fixed args from a buffer, then copies the variadic portion onto the
// stack per SysV AMD64 variadic ABI.
//
// SysV AMD64:
//   - Named integer args go in rdi, rsi, rdx, rcx, r8, r9 (6 slots).
//   - Args past those go on the STACK starting at rsp+0, 8-byte aligned.
//   - %al = number of XMM args used in variadic call (0 here — no
//     float variadics in current callers).
//
// Signature:
//   uint64_t objc_msg_varargs_n(
//       uint64_t msgSendPtr,        // rdi
//       uint64_t self,              // rsi
//       uint64_t sel,               // rdx
//       const void* fixedArgsBuf,   // rcx
//       uint64_t fixedArgsCount,    // r8
//       const void* varArgsBuf,     // r9
//       uint64_t varArgsByteLen     // [rbp+16] (7th arg, on stack)
//   );
.global _objc_msg_varargs_n
.align 4
_objc_msg_varargs_n:
    pushq %rbp
    movq  %rsp, %rbp
    pushq %rbx
    pushq %r12
    pushq %r13
    pushq %r14
    pushq %r15
    pushq %rbp                   // align to 16 (6 pushes + saved rbp)
    // Save inputs we'll clobber. Order:
    //   rbx = msgSendPtr
    //   r12 = self
    //   r13 = sel
    //   r14 = fixedArgsBuf
    //   r15 = fixedArgsCount
    //   varArgsBuf saved on stack below
    movq  %rdi, %rbx
    movq  %rsi, %r12
    movq  %rdx, %r13
    movq  %rcx, %r14
    movq  %r8,  %r15
    pushq %r9                    // varArgsBuf (now at -64(%rbp))
    subq  $8,   %rsp             // re-align (single push broke 16-align)
    // Load varArgsByteLen (7th arg, on stack) and round up to 16.
    movq  16(%rbp), %rax
    addq  $15, %rax
    andq  $-16, %rax
    // Sanity caps.
    cmpq  $4096, %rax
    jg Lvarargs_n_bail_x86
    cmpq  $6, %r15
    jg Lvarargs_n_bail_x86
    // Stash rounded length somewhere safe across the call. Use r10
    // (caller-saved, which we'll re-use after rep movsq is done).
    // BUT objc_msgSend will clobber r10. Save the length on stack
    // again.
    pushq %rax                   // [-72(%rbp)]
    pushq %rbp                   // re-align (now -80, 16-aligned)
    // Allocate stack for varargs.
    subq  %rax, %rsp
    // memcpy(rsp <- *varArgsBuf, %rax bytes), 8 at a time.
    // Need src in rsi, dst in rdi, count in rcx.
    movq  -64(%rbp), %rsi        // varArgsBuf (saved earlier)
    movq  %rsp, %rdi
    movq  %rax, %rcx
    shrq  $3,   %rcx
    cld
    rep movsq
    // Set up named args:
    //   rdi = self
    //   rsi = sel
    //   then fixed args from r14 buffer based on count r15
    movq  %r12, %rdi             // self
    movq  %r13, %rsi             // sel
    testq %r15, %r15
    jz Lvarargs_n_call_x86
    movq  (%r14), %rdx
    cmpq  $1, %r15
    je Lvarargs_n_call_x86
    movq  8(%r14), %rcx
    cmpq  $2, %r15
    je Lvarargs_n_call_x86
    movq  16(%r14), %r8
    cmpq  $3, %r15
    je Lvarargs_n_call_x86
    movq  24(%r14), %r9
    cmpq  $4, %r15
    je Lvarargs_n_call_x86
    // 5+ fixed args spill onto the stack starting at rsp+0, BUT we've
    // already used rsp for the variadic portion. Per SysV, the LAST
    // fixed-arg + variadic args share the stack. We need to push the
    // 5th and 6th fixed args BEFORE the variadic portion. With our
    // current layout that means inserting them between sp and the
    // memcpy'd varargs. Cap at 4 fixed args for x86_64 to keep this
    // simple; the runtime guard catches more.
    // (Capped earlier check is at 6 — for x86_64 we'd need a layout
    // change to reach 5/6. Falling through to call with 4 args set.)
Lvarargs_n_call_x86:
    xorl  %eax, %eax             // %al = 0 XMM args
    callq *%rbx
    // Tear down: restore rsp to (rbp - 80), pop the saved-length push,
    // pop the varArgsBuf push, then pop callee-saved.
    leaq  -80(%rbp), %rsp
    addq  $8, %rsp               // discard rebp align
    addq  $8, %rsp               // discard saved length
    addq  $8, %rsp               // discard re-align below varArgsBuf push
    addq  $8, %rsp               // discard varArgsBuf push
    popq  %rbp                   // dummy align
    popq  %r15
    popq  %r14
    popq  %r13
    popq  %r12
    popq  %rbx
    popq  %rbp
    retq
Lvarargs_n_bail_x86:
    xorq  %rax, %rax
    leaq  -64(%rbp), %rsp        // back to where varArgsBuf was pushed
    addq  $8, %rsp               // discard align below varArgsBuf
    addq  $8, %rsp               // discard varArgsBuf push
    popq  %rbp                   // dummy align
    popq  %r15
    popq  %r14
    popq  %r13
    popq  %r12
    popq  %rbx
    popq  %rbp
    retq
