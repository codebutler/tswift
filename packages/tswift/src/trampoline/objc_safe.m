// objc_safe.m — wraps a single objc_msgSend call in @try/@catch so a
// raised NSException is caught at the C boundary instead of unwinding
// through Bun's zig runtime (which panics with "A C++ exception
// occurred"). Without this shim, calling -[SKPurchaseIntent init] (or
// any abstract-class init that raises NSInvalidArgumentException)
// kills the whole Bun process.
//
// This is the ONLY ObjC-syntax source file in the trampoline tree.
// It exists because @try/@catch requires the ObjC compiler — pure C
// (cross_thread.c) can't express it on the modern 64-bit ABI, where
// NSException is implemented as a C++ exception with Itanium-style
// landing pads.
//
// The shim is intentionally minimal — one function, no autorelease
// pool dance, no exception-class filtering. Callers wanting more
// sophisticated handling should build on top.

#import <Foundation/Foundation.h>
#include <stdint.h>
#include <string.h>

// Result struct returned by objc_msg_safe. The 64-bit `result` field
// is meaningful only when `caught == 0`. When an exception was caught,
// `name` and `reason` point at malloc'd UTF-8 C strings the caller
// MUST free; both are NULL if extraction itself failed.
typedef struct {
    uint64_t result;
    int      caught;     // 0 = success, 1 = NSException caught
    char    *name;       // malloc'd UTF-8, caller frees; NULL if N/A
    char    *reason;     // malloc'd UTF-8, caller frees; NULL if N/A
} objc_safe_result_t;

// Result struct for objc_msg_safe_invocation_full. Separate from
// objc_safe_result_t rather than an extension of it, so the existing
// fixed-arity path's ABI is untouched.
//
// `result` is the declared return LENGTH in bytes (0 for void), not the
// value — the value lives in the caller's buffer.
typedef struct {
    uint64_t result;       // declared return length in bytes
    int      caught;       // 0 = success, 1 = exception
    char    *name;         // malloc'd UTF-8, caller frees; NULL if N/A
    char    *reason;       // malloc'd UTF-8, caller frees; NULL if N/A
    uint64_t resultAlign;  // declared return alignment
    uint64_t exception;    // retained NSException, or 0; release via
                           // objc_safe_release_exception
} objc_safe_full_result_t;

static char *_dup_nsstring(NSString *s) {
    if (s == nil) return NULL;
    const char *utf8 = [s UTF8String];
    if (utf8 == NULL) return NULL;
    size_t len = strlen(utf8);
    char *out = (char *)malloc(len + 1);
    if (out == NULL) return NULL;
    memcpy(out, utf8, len + 1);
    return out;
}

// Generic safe-dispatch entry point: wraps an objc_msgSend call of
// arbitrary arity (0..6 integer/pointer args) in @try/@catch.
//
// Caller passes the 32-byte result-struct buffer + the args buffer
// (8 bytes per arg) + arg count. Each cast below tells the C compiler
// the exact arity so the right number of register slots are loaded
// per AAPCS64 / SysV — same machinery the codegen uses elsewhere.
//
// Limit of 6 args: covers self+sel + 6 user args = 8 integer-bank
// register slots, the AAPCS64 / SysV cap for register-passed integer
// args. >6 would spill to the stack and need a different layout (the
// same constraint as _objc_msg_varargs_n).
//
// Float args, struct args, and HFA returns are NOT supported through
// this safe path — only integer / pointer arguments and uint64
// returns. For those shapes, route through the unsafe trampoline
// directly; safe-dispatch is for the alloc/init / introspection
// surface where exception risk is highest.
void objc_msg_safe_n(
    objc_safe_result_t *out,
    void *msgSendPtr,
    uint64_t target,
    uint64_t sel,
    const uint64_t *args,
    uint64_t argCount
) {
    out->result = 0;
    out->caught = 0;
    out->name   = NULL;
    out->reason = NULL;

    typedef uint64_t (*M0)(uint64_t, uint64_t);
    typedef uint64_t (*M1)(uint64_t, uint64_t, uint64_t);
    typedef uint64_t (*M2)(uint64_t, uint64_t, uint64_t, uint64_t);
    typedef uint64_t (*M3)(uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);
    typedef uint64_t (*M4)(uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);
    typedef uint64_t (*M5)(uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);
    typedef uint64_t (*M6)(uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);

    @try {
        switch (argCount) {
        case 0: out->result = ((M0)msgSendPtr)(target, sel); break;
        case 1: out->result = ((M1)msgSendPtr)(target, sel, args[0]); break;
        case 2: out->result = ((M2)msgSendPtr)(target, sel, args[0], args[1]); break;
        case 3: out->result = ((M3)msgSendPtr)(target, sel, args[0], args[1], args[2]); break;
        case 4: out->result = ((M4)msgSendPtr)(target, sel, args[0], args[1], args[2], args[3]); break;
        case 5: out->result = ((M5)msgSendPtr)(target, sel, args[0], args[1], args[2], args[3], args[4]); break;
        case 6: out->result = ((M6)msgSendPtr)(target, sel, args[0], args[1], args[2], args[3], args[4], args[5]); break;
        default:
            // Caller violated the documented 0..6 cap.
            out->caught = 1;
            out->name   = _dup_nsstring(@"objc_safe_argcount_overflow");
            out->reason = _dup_nsstring([NSString stringWithFormat:@"objc_msg_safe_n: argCount=%llu exceeds 6-arg cap", (unsigned long long)argCount]);
            return;
        }
    } @catch (NSException *e) {
        out->caught = 1;
        out->name   = _dup_nsstring([e name]);
        out->reason = _dup_nsstring([e reason]);
    } @catch (id e) {
        out->caught = 1;
        out->name   = _dup_nsstring(@"<non-NSException>");
        out->reason = _dup_nsstring([e description]);
    }
}

// objc_msg_safe_invocation — fully general safe-dispatch via
// NSInvocation. Handles ANY method signature (struct args, struct
// returns, float args, double args, HFA returns, etc.) without per-
// arity / per-type C glue. The cost is ~10x slower than the direct
// objc_msg_safe_n path due to NSInvocation's reflection overhead,
// but for introspection / probe-the-init use cases that's irrelevant.
//
// Args buffer layout: each arg is 16 bytes:
//   [0..7]   value (8 bytes — int64, ptr, double bit pattern)
//   [8]      type tag:
//              'q' = int64        'Q' = uint64
//              'd' = double        'f' = float (low 32 bits)
//              '@' = object        '#' = class
//              ':' = selector       '*' = char*
//              other tags rejected with caught=1 + reason="unsupported tag"
//   [9..15]  padding
//
// Result handling: writes the first 8 bytes of the return value into
// out->result. For struct returns ≤8 bytes (NSRange, NSPoint, NSSize)
// the caller can decode by knowing the method signature; for HFA / large
// struct returns the caller should pass a separate output buffer (not
// supported here — use objc_msg_safe_n with the right cast or the
// unsafe trampoline path).
//
// For void returns, out->result is left at 0.
//
// All exceptions during NSMethodSignature lookup, [setArgument: atIndex:]
// validation, or [invoke] dispatch are caught and surfaced via the
// standard caught/name/reason fields.
void objc_msg_safe_invocation(
    objc_safe_result_t *out,
    uint64_t target,
    uint64_t sel,
    const uint8_t *args,        // 16 bytes per arg
    uint64_t argCount
) {
    out->result = 0;
    out->caught = 0;
    out->name   = NULL;
    out->reason = NULL;

    @try {
        id obj = (__bridge id)(void *)(uintptr_t)target;
        SEL selector = (SEL)(uintptr_t)sel;
        NSMethodSignature *sig = [obj methodSignatureForSelector:selector];
        if (sig == nil) {
            // Synthetic NSException to surface "unrecognized selector"
            // through the standard catch path below.
            @throw [NSException
                exceptionWithName:NSInvalidArgumentException
                           reason:[NSString stringWithFormat:
                               @"unrecognized selector %@ sent to %@",
                               NSStringFromSelector(selector),
                               NSStringFromClass([obj class])]
                         userInfo:nil];
        }
        if ([sig numberOfArguments] != 2 + argCount) {
            @throw [NSException
                exceptionWithName:NSInvalidArgumentException
                           reason:[NSString stringWithFormat:
                               @"argCount mismatch: signature wants %lu, got %llu",
                               (unsigned long)([sig numberOfArguments] - 2),
                               (unsigned long long)argCount]
                         userInfo:nil];
        }

        NSInvocation *inv = [NSInvocation invocationWithMethodSignature:sig];
        [inv setTarget:obj];
        [inv setSelector:selector];

        for (uint64_t i = 0; i < argCount; i++) {
            const uint8_t *entry = args + (i * 16);
            char tag = (char)entry[8];
            const void *val = entry; // first 8 bytes
            switch (tag) {
            case 'q': case 'Q': case '@': case '#': case ':': case '*':
            case 'i': case 'I': case 'l': case 'L': case 's': case 'S':
            case 'c': case 'C': case 'B': case '^':
                [inv setArgument:(void *)val atIndex:(NSInteger)(2 + i)];
                break;
            case 'd':
                [inv setArgument:(void *)val atIndex:(NSInteger)(2 + i)];
                break;
            case 'f': {
                // Low 32 bits hold the float bit pattern.
                float f;
                memcpy(&f, val, sizeof(float));
                [inv setArgument:&f atIndex:(NSInteger)(2 + i)];
                break;
            }
            default:
                @throw [NSException
                    exceptionWithName:NSInvalidArgumentException
                               reason:[NSString stringWithFormat:
                                   @"objc_msg_safe_invocation: unsupported arg tag '%c' at index %llu",
                                   tag, (unsigned long long)i]
                             userInfo:nil];
            }
        }

        [inv invoke];

        // Read the return value (first 8 bytes; caller decodes per
        // signature). Skip for void return.
        const char *retType = [sig methodReturnType];
        if (retType != NULL && retType[0] != 'v') {
            NSUInteger retSize = [sig methodReturnLength];
            if (retSize > 0 && retSize <= 8) {
                [inv getReturnValue:&out->result];
            } else if (retSize > 0) {
                // >8 byte return — write low 8 bytes only as a partial
                // read indicator; caller should know the signature and
                // route to the unsafe trampoline for full struct
                // returns. Don't fail — the call did succeed.
                uint8_t buf[64] = {0};
                if (retSize <= sizeof(buf)) {
                    [inv getReturnValue:buf];
                    memcpy(&out->result, buf, 8);
                }
            }
        }
    } @catch (NSException *e) {
        out->caught = 1;
        out->name   = _dup_nsstring([e name]);
        out->reason = _dup_nsstring([e reason]);
    } @catch (id e) {
        out->caught = 1;
        out->name   = _dup_nsstring(@"<non-NSException>");
        out->reason = _dup_nsstring([e description]);
    }
}


// ─── objc_msg_safe_invocation_full ──────────────────────────────
//
// As objc_msg_safe_invocation, but preserves the WHOLE declared return
// value instead of its first eight bytes.
//
// The eight-byte form cannot express an NSRect, an HFA, or any struct the
// method actually declares, and truncating one produces a plausible-looking
// partial value rather than an error. So the caller gets all of it,
// its declared size and alignment, and whether there was an exception.
//
// `out->result` carries the declared return LENGTH on success (0 for void).
// `out->resultAlign` carries the declared alignment. The bytes go to
// `resultBuf`, which the caller sizes; a return larger than `resultCap` is
// reported as an exception rather than written partially, because a short
// write here is exactly the silent truncation this replaces.
//
// `out->exception` is a RETAINED NSException when one was caught, so the
// caller can inspect it beyond name and reason. It must be released with
// objc_safe_release_exception.
void objc_msg_safe_invocation_full(
    objc_safe_full_result_t *out,
    uint64_t target,
    uint64_t sel,
    const uint8_t *args,
    uint64_t argCount,
    uint8_t *resultBuf,
    uint64_t resultCap
) {
    out->result = 0;
    out->caught = 0;
    out->name   = NULL;
    out->reason = NULL;
    out->resultAlign = 0;
    out->exception = 0;

    @try {
        id obj = (__bridge id)(void *)(uintptr_t)target;
        SEL selector = (SEL)(uintptr_t)sel;
        NSMethodSignature *sig = [obj methodSignatureForSelector:selector];
        if (sig == nil) {
            @throw [NSException
                exceptionWithName:NSInvalidArgumentException
                           reason:[NSString stringWithFormat:
                               @"unrecognized selector %@ sent to %@",
                               NSStringFromSelector(selector),
                               NSStringFromClass([obj class])]
                         userInfo:nil];
        }
        if ([sig numberOfArguments] != 2 + argCount) {
            @throw [NSException
                exceptionWithName:NSInvalidArgumentException
                           reason:[NSString stringWithFormat:
                               @"argCount mismatch: signature wants %lu, got %llu",
                               (unsigned long)([sig numberOfArguments] - 2),
                               (unsigned long long)argCount]
                         userInfo:nil];
        }

        NSInvocation *inv = [NSInvocation invocationWithMethodSignature:sig];
        [inv setTarget:obj];
        [inv setSelector:selector];

        for (uint64_t i = 0; i < argCount; i++) {
            const uint8_t *entry = args + (i * 16);
            char tag = (char)entry[8];
            const void *val = entry;
            switch (tag) {
            case 'q': case 'Q': case '@': case '#': case ':': case '*':
            case 'i': case 'I': case 'l': case 'L': case 's': case 'S':
            case 'c': case 'C': case 'B': case '^': case 'd':
                [inv setArgument:(void *)val atIndex:(NSInteger)(2 + i)];
                break;
            case 'f': {
                float f;
                memcpy(&f, val, sizeof(float));
                [inv setArgument:&f atIndex:(NSInteger)(2 + i)];
                break;
            }
            default:
                @throw [NSException
                    exceptionWithName:NSInvalidArgumentException
                               reason:[NSString stringWithFormat:
                                   @"objc_msg_safe_invocation_full: unsupported arg tag '%c' at index %llu",
                                   tag, (unsigned long long)i]
                             userInfo:nil];
            }
        }

        [inv invoke];

        const char *retType = [sig methodReturnType];
        if (retType != NULL && retType[0] != 'v') {
            NSUInteger retSize = [sig methodReturnLength];
            NSUInteger align = 0;
            NSGetSizeAndAlignment(retType, NULL, &align);
            out->resultAlign = (uint64_t)align;
            if (retSize > resultCap) {
                @throw [NSException
                    exceptionWithName:NSInvalidArgumentException
                               reason:[NSString stringWithFormat:
                                   @"return value is %lu bytes but the caller supplied %llu; "
                                    "refusing to truncate",
                                   (unsigned long)retSize,
                                   (unsigned long long)resultCap]
                             userInfo:nil];
            }
            if (retSize > 0) {
                [inv getReturnValue:resultBuf];
                out->result = (uint64_t)retSize;
            }
        }
    } @catch (NSException *e) {
        out->caught = 1;
        out->name   = _dup_nsstring([e name]);
        out->reason = _dup_nsstring([e reason]);
        out->exception = (uint64_t)(uintptr_t)(__bridge_retained void *)e;
    } @catch (id e) {
        out->caught = 1;
        out->name   = _dup_nsstring(@"NonNSException");
        out->reason = _dup_nsstring(@"a non-NSException object was thrown");
        (void)e;
    }
}

/// Release the exception `objc_msg_safe_invocation_full` retained.
void objc_safe_release_exception(uint64_t exception) {
    if (exception == 0) return;
    NSException *e = (__bridge_transfer NSException *)(void *)(uintptr_t)exception;
    (void)e;
}
