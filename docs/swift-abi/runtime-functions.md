# Swift runtime function reference

A quick-reference card of `swift_*` runtime entrypoints. For each: C signature, defining file, one-
line "when to use", and ABI quirks.

All declared `SWIFT_CC(swift)` unless noted — this means they take args
in the standard Swift calling convention (including `self` in x20 for
method-shaped entry points). The `SWIFT_CC(swiftasync)` variants use
the async convention (x22) and suspend the caller.

## Metadata lookup

### swift_getGenericMetadata

```cpp
MetadataResponse
swift_getGenericMetadata(MetadataRequest request,
                         const void * const *arguments,
                         const TypeContextDescriptor *description);
```
- Source: `Runtime/Metadata.h:279`.
- Returns `{Metadata*, MetadataState}` packed into 2 words (x0, x1).
- `request` = 0 for "blocking complete".
- `arguments` = array of `[metadataArg0, metadataArg1, …, wt00, wt01, …]`
  — all generic args' metadata followed by all their witness tables.
- `description` = pointer to the type's nominal type descriptor (Mn symbol).
- **Single unified entry for all bound-generic lookups.** Do NOT call
  per-type metadata accessors (`$s...Ma`) for multi-generic types —
  the caching wrappers clobber x2 and crash.

### swift_getSingletonMetadata

```cpp
MetadataResponse
swift_getSingletonMetadata(MetadataRequest request,
                           const TypeContextDescriptor *description);
```
- Source: `Runtime/Metadata.h:228`.
- For non-generic types that need singleton (in-place) initialization.
- Used when a type's descriptor flags have `SingletonMetadataInitialization`.

### swift_getTupleTypeMetadata / 2 / 3

```cpp
MetadataResponse
swift_getTupleTypeMetadata(MetadataRequest request, TupleTypeFlags flags,
                           const Metadata * const *elements,
                           const char *labels,
                           const ValueWitnessTable *proposedWitnesses);

MetadataResponse
swift_getTupleTypeMetadata2(MetadataRequest request,
                            const Metadata *elt0, const Metadata *elt1,
                            const char *labels,
                            const ValueWitnessTable *proposedWitnesses);

MetadataResponse
swift_getTupleTypeMetadata3(MetadataRequest request,
                            const Metadata *elt0, const Metadata *elt1,
                            const Metadata *elt2, const char *labels,
                            const ValueWitnessTable *proposedWitnesses);
```
- Source: `Runtime/Metadata.h:609-626`.
- 2-element and 3-element specializations exist for hot paths.
- `labels` = space-separated null-terminated string, or null for unlabeled.
- **flags encoding** (`MetadataValues.h:1478-1518`): low 16 bits = element count,
  bit 16 = NonConstantLabels. 4+ elements takes the pointer-array path; the fixed-arity
  2/3 variants do not take a flags word.
- `proposedWitnesses` = pass null to let the runtime synthesize a VWT from the
  element types. Used by the compiler to thread through a statically-known VWT
  for constant-label tuples.

### swift_getFunctionTypeMetadata / 0 / 1 / 2 / 3

```cpp
const FunctionTypeMetadata *
swift_getFunctionTypeMetadata(FunctionTypeFlags flags,
                              const Metadata *const *parameters,
                              const uint32_t *parameterFlags,
                              const Metadata *result);

// Fixed-arity variants (no parameterFlags array — only usable when
// FunctionTypeFlags.ParamFlags is clear):
const FunctionTypeMetadata *
swift_getFunctionTypeMetadata0(FunctionTypeFlags flags, const Metadata *result);
const FunctionTypeMetadata *
swift_getFunctionTypeMetadata1(FunctionTypeFlags, const Metadata *a0,
                               const Metadata *result);
const FunctionTypeMetadata *
swift_getFunctionTypeMetadata2(FunctionTypeFlags, const Metadata *a0,
                               const Metadata *a1, const Metadata *result);
const FunctionTypeMetadata *
swift_getFunctionTypeMetadata3(FunctionTypeFlags, const Metadata *a0,
                               const Metadata *a1, const Metadata *a2,
                               const Metadata *result);

// Feature-specific variants:
const FunctionTypeMetadata *
swift_getFunctionTypeMetadataDifferentiable(
    FunctionTypeFlags flags, FunctionMetadataDifferentiabilityKind diffKind,
    const Metadata *const *parameters, const uint32_t *parameterFlags,
    const Metadata *result);

const FunctionTypeMetadata *
swift_getFunctionTypeMetadataGlobalActor(
    FunctionTypeFlags flags, FunctionMetadataDifferentiabilityKind diffKind,
    const Metadata *const *parameters, const uint32_t *parameterFlags,
    const Metadata *result, const Metadata *globalActor);

const FunctionTypeMetadata *
swift_getExtendedFunctionTypeMetadata(
    FunctionTypeFlags flags, FunctionMetadataDifferentiabilityKind diffKind,
    const Metadata *const *parameters, const uint32_t *parameterFlags,
    const Metadata *result, const Metadata *globalActor,
    ExtendedFunctionTypeFlags extFlags, const Metadata *thrownError);
```
- Source: `Runtime/Metadata.h:485-539`.
- Returns `const FunctionTypeMetadata *` (a plain pointer — NOT a
  MetadataResponse pair). Not gated by MetadataRequest state; function
  metadata is always complete.
- `flags` = `FunctionTypeFlags` with param count in low 16 bits and feature
  bits (convention, throws, async, escaping, sendable, etc.) in high bits.
  See [metadata-layouts.md](metadata-layouts.md#targetfunctiontypemetadata--metadatah1529).
- `parameters` = array of param Metadata*; `parameterFlags` = parallel u32
  array (inout, ownership, isolated, noDerivative) or null if unused. Only
  the generic variant takes these; 0/1/2/3 assume no param flags.

### swift_getOpaqueTypeMetadata / swift_getOpaqueTypeConformance

```cpp
// swift_getOpaqueTypeMetadata(request, substitutions, descriptor, index)
// swift_getOpaqueTypeConformance(substitutions, descriptor, index)
```
- Source: `Runtime/Metadata.h` (search for `swift_getOpaqueTypeMetadata`).
- Resolves `some Protocol` opaque return types at runtime.
- `index` selects among a decl's multiple opaque generic params (for
  things like `func f() -> (some View, some View)`).

### swift_getAssociatedTypeWitness

```cpp
MetadataResponse swift_getAssociatedTypeWitness(
    MetadataRequest request,
    WitnessTable *wtable,
    const Metadata *conformingType,
    const ProtocolRequirement *reqBase,
    const ProtocolRequirement *assocType);
```
- Source: `Runtime/Metadata.h:386`.
- Resolves `T.AssocType` given a witness table for `T: P` and a pointer
  to the associated-type requirement within P's ProtocolRequirement[].

### swift_getAssociatedConformanceWitness

```cpp
// swift_getAssociatedConformanceWitness(WitnessTable*, conformingType,
//                                       assocType, reqBase, assocReq)
```
- Source: `Runtime/Metadata.h` (near associated-type entry).
- Resolves a conformance-of-associated-type (e.g. `T.Element : Hashable`)
  when needed for forming a call-site generic arg vector.

### swift_getExtendedExistentialTypeMetadata

```cpp
MetadataResponse swift_getExtendedExistentialTypeMetadata(
    const ExtendedExistentialTypeShape *shape,
    ... generalizationArgs);
```
- Source: `Runtime/Metadata.h:844`.
- Constructs metadata for constrained existentials like `any P where
  P.Assoc == Foo`. Swift 5.7+.

## Protocol conformance lookup

### swift_conformsToProtocol / swift_conformsToProtocol2 / swift_conformsToProtocol3

```cpp
const WitnessTable *swift_conformsToProtocol(const Metadata *type,
                                             const void *protocol);
const WitnessTable *swift_conformsToProtocol2(const Metadata *type,
                                              const ProtocolDescriptor *protocol);
```
- Source: `Runtime/Casting.h:244-253`.
- Checks whether `type` conforms to `protocol` and returns the witness
  table, or null if no conformance.
- The `2` and `3` variants differ in ptrauth signing of the protocol
  argument on arm64e.

## Key paths

### swift_getKeyPath

```cpp
const HeapObject *swift_getKeyPath(const void *pattern,
                                   const void *arguments);
```
- Source: `Runtime/Metadata.h:1019`.
- Instantiates a KeyPath object from a compiler-emitted pattern. See
  `docs/ABI/KeyPaths.md` in the source.
- `arguments` = array of generic-environment substitutions plus any
  captures for computed components.
- The returned `HeapObject*` is a retained `KeyPath<Root, Value>`.

## Heap & retain/release

### swift_allocObject

```cpp
HeapObject *swift_allocObject(HeapMetadata const *metadata,
                              size_t requiredSize,
                              size_t requiredAlignmentMask);
```
- Source: `Runtime/HeapObject.h:65`.
- Allocates a Swift class instance. Returns a retained pointer.

### swift_allocBox / swift_makeBoxUnique

```cpp
BoxPair swift_allocBox(Metadata const *type);  // SWIFT_CC(swift)
BoxPair swift_makeBoxUnique(OpaqueValue *buffer, Metadata const *type,
                            size_t alignMask);
```
- Source: `Runtime/HeapObject.h:108, 116`.
- Boxes a value — used for indirect enum cases, large existentials, etc.
- `BoxPair = {HeapObject *object, OpaqueValue *buffer}`.

### swift_retain / swift_release

```cpp
HeapObject *swift_retain(HeapObject *object);        // SWIFT_REFCOUNT_CC
void        swift_release(HeapObject *object);       // SWIFT_REFCOUNT_CC
HeapObject *swift_retain_n(HeapObject *object, uint32_t n);
void        swift_nonatomic_retain(HeapObject *object);
void        swift_nonatomic_release(HeapObject *object);
```
- Source: `Runtime/HeapObject.h:141, 178`.
- `SWIFT_REFCOUNT_CC` is a specialized calling convention (`preserve_most`
  on LLVM) that preserves most callee-clobbered registers — call through
  the normal Swift CC from FFI and it'll work identically.
- Passing null to `swift_retain` / `swift_release` is safe (no-op). On
  Darwin ARM64, pointers with the MSB set (ObjC tagged pointers, kernel
  addresses) are also no-op via `isValidPointerForNativeRetain`.

## Dynamic casting

### swift_dynamicCast (family)

```cpp
bool swift_dynamicCast(OpaqueValue *dest, OpaqueValue *src,
                       const Metadata *srcType, const Metadata *targetType,
                       DynamicCastFlags flags);

// Also: swift_dynamicCastClass, swift_dynamicCastUnknownClass,
//       swift_dynamicCastClassUnconditional, swift_dynamicCastMetatype,
//       swift_dynamicCastForeignClass, ...
```
- Source: `Runtime/Casting.h` (many variants).
- `flags` controls unconditional-trap vs. nil-on-failure behavior and
  whether src is consumed.

## Concurrency

### swift_task_create

```cpp
AsyncTaskAndContext swift_task_create(
    size_t taskCreateFlags,
    TaskOptionRecord *options,
    const Metadata *futureResultType,
    void *closureEntry, HeapObject *closureContext);
```
- Source: `Runtime/Concurrency.h:54`.
- Creates an AsyncTask + an AsyncContext. See [async-abi.md](async-abi.md).

### swift_task_switch

```cpp
SWIFT_CC(swiftasync)
void swift_task_switch(SWIFT_ASYNC_CONTEXT AsyncContext *resumeToContext,
                       TaskContinuationFunction *resumeFunction,
                       SerialExecutorRef newExecutor);
```
- Source: `Runtime/Concurrency.h:735`.
- Synchronously suspend current context, schedule resume on `newExecutor`.
- Uses async CC — context in x22.

### swift_task_enqueue / …Global / …TaskOnExecutor

```cpp
void swift_task_enqueue(Job *job, SerialExecutorRef executor);
void swift_task_enqueueGlobal(Job *job);
void swift_task_enqueueTaskOnExecutor(AsyncTask *task, SerialExecutorRef executor);
```
- Source: `Runtime/Concurrency.h:748, 758, 768`.

### swift_continuation_init / _await / _resume / _throwingResume / …WithError

```cpp
AsyncTask *swift_continuation_init(ContinuationAsyncContext *context,
                                   AsyncContinuationFlags flags);
SWIFT_CC(swiftasync)
void swift_continuation_await(ContinuationAsyncContext *context);
void swift_continuation_resume(AsyncTask *continuation);
void swift_continuation_throwingResume(AsyncTask *continuation);
void swift_continuation_throwingResumeWithError(AsyncTask *continuation,
                                                SwiftError *error);
```
- Source: `Runtime/Concurrency.h:915-935`.
- **The intended FFI bridge point for async.** See [async-abi.md](async-abi.md).

## Finding signatures quickly

Grep `../swift-source/include/swift/Runtime/` for the full file list.
The authoritative sources:

- `Metadata.h` — metadata accessors, tuple/generic/opaque constructors.
- `Casting.h` — conformsToProtocol, dynamicCast.
- `HeapObject.h` — retain/release/alloc.
- `Concurrency.h` — everything async/task.
- `RuntimeFunctions.def` — the big x-macro list the compiler uses to
  declare runtime fns with their LLVM attributes (memory effects,
  exceptions, etc.). Useful when you need to know if a call can throw
  or is readonly.
