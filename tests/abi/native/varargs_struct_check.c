/*
 * Verify struct and scalar variadic arguments through `objc_msg_varargs_n`.
 *
 * No SDK Objective-C method takes a struct variadic — `stringWithFormat:` and
 * friends take scalars and objects — so there is nothing in the frameworks to
 * test this against. This supplies variadic callees that read their arguments
 * back with `va_arg`, which is the only way to know the bytes landed where the
 * ABI says rather than merely that the call returned.
 *
 * Three cases, narrowing: no variadics at all, one scalar, then a struct. A
 * broader first attempt at this harness crashed and the cause was assumed to
 * be the thunk; these three showed the thunk was fine and the harness was not.
 *
 *   cc -arch arm64 -o /tmp/vacheck tests/abi/native/varargs_struct_check.c \
 *      packages/tswift/src/trampoline/objc_call_arm64.s && /tmp/vacheck
 */
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
typedef struct { int64_t a, b; } Pair;
static int64_t plain3(void *s, void *c, int64_t tag) { (void)s;(void)c; return tag + 100; }
static int64_t va_one(void *s, void *c, int64_t tag, ...) {
    (void)s;(void)c; va_list ap; va_start(ap, tag); int64_t n = va_arg(ap, int64_t); va_end(ap);
    return tag + n;
}
static int64_t va_pair(void *s, void *c, int64_t tag, ...) {
    (void)s;(void)c; va_list ap; va_start(ap, tag); Pair p = va_arg(ap, Pair); va_end(ap);
    return tag + p.a + p.b;
}
extern uint64_t objc_msg_varargs_n(uint64_t, uint64_t, uint64_t, const void*, uint64_t, const void*, uint64_t);
void bun_async_call_resume(void) {}
void xthread_invoke(void) {}
int main(void) {
    uint64_t fixed[1] = { 10 };
    int ok = 1;

    /* No variadics: the fixed argument alone must reach x2. */
    uint64_t a = objc_msg_varargs_n((uint64_t)(uintptr_t)plain3, 0, 0, fixed, 1, 0, 0);
    ok &= a == 110;
    printf("no variadics    : %llu want 110 -> %s\n",
           (unsigned long long)a, a == 110 ? "PASS" : "FAIL");

    /* One scalar variadic. */
    int64_t one[1] = { 5 };
    uint64_t b = objc_msg_varargs_n((uint64_t)(uintptr_t)va_one, 0, 0, fixed, 1, one, sizeof one);
    ok &= b == 15;
    printf("one int variadic: %llu want 15  -> %s\n",
           (unsigned long long)b, b == 15 ? "PASS" : "FAIL");

    /* A struct by value, occupying two whole 8-byte slots — the layout the
     * TypeScript packer emits for a VarArgStruct. */
    int64_t pr[2] = { 3, 4 };
    uint64_t c = objc_msg_varargs_n((uint64_t)(uintptr_t)va_pair, 0, 0, fixed, 1, pr, sizeof pr);
    ok &= c == 17;
    printf("struct variadic : %llu want 17  -> %s\n",
           (unsigned long long)c, c == 17 ? "PASS" : "FAIL");

    return ok ? 0 : 1;
}
