# Metadata layouts

Source: `../swift-source/include/swift/ABI/Metadata.h` (5434 lines),
`ValueWitnessTable.h`, `ValueWitness.def`. Swift 6.3.

All offsets are in **bytes** on a 64-bit platform (8-byte pointers).

## The metadata pointer "address point"

Every type metadata object has a small negatively-offset prefix (reached
via `asFullMetadata(ptr)`) and a positively-offset body. The pointer you
get back from a metadata accessor (`$s...Ma`) points at the **address
point**, between the two. Offset 0 = `Kind` word.

```
 -------- asFullMetadata(m) --------
  [-0x08]  ValueWitnessTable*      ← one ptr before the address point
  [-0x10]  layoutString* (opt)     (only if HasLayoutString in flags)
 ======== address point ===========
  [+0x00]  Kind           ← also doubles as isa ptr for classes
  [+0x08]  (kind-specific body)
```

For a class object the Kind word IS the ObjC isa — which is why
`MetadataKind::Class` is 0 (it has to be a valid isa pointer).

### Reading VWT from a metadata pointer

```cpp
auto vwt = *(void**)(metadata - 8);  // or asFullMetadata(m)->ValueWitnesses
```

## Value witness table (VWT)

Source: `include/swift/ABI/ValueWitness.def` (the x-macro list) + `ValueWitnessTable.h`.

VWT is an array of 8 function pointers followed by 4 data words. The
"enum witnesses" extension is only present if `flags.hasEnumWitnesses()`.

```
Offset | Size | Field                           | Signature
-------|------|---------------------------------|-------------------
0x00   |  8   | initializeBufferWithCopyOfBuffer| T*(B*, B*, M*)
0x08   |  8   | destroy                         | void(T*, M*)
0x10   |  8   | initializeWithCopy              | T*(T* dst, T* src, M*)
0x18   |  8   | assignWithCopy                  | T*(T* dst, T* src, M*)  ← DESTROYS prior dst
0x20   |  8   | initializeWithTake              | T*(T* dst, T* src, M*)  (consumes src)
0x28   |  8   | assignWithTake                  | T*(T* dst, T* src, M*)
0x30   |  8   | getEnumTagSinglePayload         | uint(const T*, uint emptyCases, M*)
0x38   |  8   | storeEnumTagSinglePayload       | void(T*, uint whichCase, uint emptyCases, M*)
0x40   |  8   | size                            | StoredSize
0x48   |  8   | stride                          | StoredSize (= size rounded up to align)
0x50   |  4   | flags                           | uint32 (ValueWitnessFlags bitfield)
0x54   |  4   | extraInhabitantCount            | uint32
-- if flags.hasEnumWitnesses, TargetEnumValueWitnessTable continues: --
0x58   |  8   | getEnumTag                      | uint(const T*, M*)
0x60   |  8   | destructiveProjectEnumData      | void(T*, M*)
0x68   |  8   | destructiveInjectEnumTag        | void(T*, uint tag, M*)
```

The `TargetTypeLayout` struct is the subset `(size, stride, flags, extraInhabitantCount)` starting at VWT offset 0x40.

**In short:**
- `vwt + 0x40` = size
- `vwt + 0x48` = stride (NEVER use `size` for buffer allocation — always use `stride`)
- `vwt + 0x50` = flags
- `vwt + 0x54` = extraInhabitantCount

### Non-POD / non-inline types

- `flags & IsNonPOD` — can't be memcpy'd; must use `initializeWithCopy`/`assignWithCopy`/`destroy`.
- `flags & IsNonInline` — can't fit in a 3-word ValueBuffer; stored out-of-line via a box.
- `flags & IsNonBitwiseTakable` — must use `initializeWithTake` instead of memcpy even for take.

## TypeMetadata (base) — `TargetMetadata<Runtime>`

The common base for all metadata. Single word at offset 0:

```
[+0x00] Kind    ← MetadataKind enum value, or isa ptr for class
```

That's it for the base. Everything else comes from subclasses.

## StructMetadata — `TargetStructMetadata<Runtime>` (Metadata.h:1358)

```
[+0x00]  Kind           = 0x200 (Struct)
[+0x08]  Description    → TargetStructDescriptor* (the nominal type descriptor)
[+0x10]  (first generic argument, if generic)
[+0x18]  (second generic arg / witness table)
  ...
```

Generic argument offset = `sizeof(TargetStructMetadata) / sizeof(ptr)` = 2.
So `$s...VMa(0)` returns a pointer P, and `P + 16` is the start of the
generic arg vector (`[meta0, meta1, ..., wt00, wt01, ...]`).

The field-offset vector, if present, lives at `StructDescriptor->FieldOffsetVectorOffset` words from the metadata base.

## EnumMetadata — `TargetEnumMetadata<Runtime>` (Metadata.h:1430)

```
[+0x00]  Kind           = 0x201 (Enum) or 0x202 (Optional)
[+0x08]  Description    → TargetEnumDescriptor*
[+0x10]  (payload size, if hasPayloadSize)
[+0x10 or +0x18]  (generic args...)
```

Same as StructMetadata but may prepend a payload-size word.

## ClassMetadata — `TargetClassMetadata<Runtime>` (Metadata.h:917)

Class metadata doubles as an ObjC class object. Layout at the address point:

```
[+0x00]  isa            → metaclass metadata (also Kind for Swift)
[+0x08]  superclass
[+0x10]  cacheData[0]   (ObjC runtime; empty cache)
[+0x18]  cacheData[1]
[+0x20]  data           (low bit = Swift class flag per swift_classAndMasks)
[+0x28]  flags          (Swift class flags — resilient, has_vtable, ...)
[+0x2C]  instanceAddressPoint (uint32)
[+0x30]  instanceSize   (uint32)
[+0x34]  instanceAlignMask (uint16)
[+0x36]  reserved (uint16)
[+0x38]  classSize      (uint32 — total class-object size including superclass + vtable)
[+0x3C]  classAddressPoint (uint32)
[+0x40]  description    → TargetClassDescriptor*
[+0x48]  ivarDestroyer  (optional)
[+0x50]  vtable entries (if HasVTable)
          ...
          then field-offset vector
          then generic args vector
```

Generic arg offset is *dynamic* for classes: see
`TargetClassDescriptor::getGenericArgumentOffset()` — it points past the
vtable, which has resilient ancestry considerations.

## TargetValueMetadata

Common base for Struct + Enum (and Optional):

```
[+0x00]  Kind
[+0x08]  Description    → TargetValueTypeDescriptor*
```

## TargetExistentialTypeMetadata — `Metadata.h:1931`

Represents the type-of-an-existential (e.g. `any View` as a first-class type). Not to be confused with the container (see [existential-container.md](existential-container.md)).

```
[+0x00]  Kind        = 0x303 (Existential)
[+0x08]  Flags       → ExistentialTypeFlags
[+0x0C]  NumProtocols
[+0x10]  superclassConstraint (optional)
[+0x10+]  ProtocolDescriptorRef[NumProtocols]
```

## TargetFunctionTypeMetadata — `Metadata.h:1529`

```
[+0x00]  Kind        = 0x302 (Function)
[+0x08]  Flags       → FunctionTypeFlags  (arg count in low 16 bits, convention
                                           in bits 16-23, Throws/ParamFlags/
                                           Escaping/Differentiable/GlobalActor/
                                           Async/Sendable/ExtendedFlags in high bits)
[+0x10]  ResultType  → Metadata*
[+0x18]  Parameters[]              (trailing; Metadata* each — count = Flags.NumParameters)
[+ ...]  ParameterFlags[]          (trailing; u32 each — present iff Flags.ParamFlags)
[+ ...]  DifferentiabilityKind     (trailing; size_t — present iff Flags.Differentiable)
[+ ...]  GlobalActorType           (trailing; Metadata* — present iff Flags.GlobalActor)
[+ ...]  ExtendedFunctionTypeFlags (trailing; size_t — present iff Flags.ExtendedFlags)
[+ ...]  ThrownErrorType           (trailing; Metadata* — present iff ExtendedFlags.TypedThrows)
```

`FunctionTypeFlags` bits (`MetadataValues.h:1158-1171`):
```
0x0000FFFF  NumParametersMask
0x00FF0000  ConventionMask     (Swift=0, Block=1, Thin=2, CFunctionPointer=3)
0x01000000  ThrowsMask
0x02000000  ParamFlagsMask     (has trailing ParameterFlags[])
0x04000000  EscapingMask
0x08000000  DifferentiableMask
0x10000000  GlobalActorMask
0x20000000  AsyncMask
0x40000000  SendableMask
0x80000000  ExtendedFlagsMask  (has trailing ExtendedFunctionTypeFlags)
```

`FunctionMetadataConvention` (`MetadataValues.h:1119`):
```
0  Swift             — Swift thick function (funcPtr, context)
1  Block             — ObjC block (pointer to _NSBlock)
2  Thin              — bare function pointer, no context
3  CFunctionPointer  — bare C function pointer
```

`ExtendedFunctionTypeFlags` bits (`MetadataValues.h:1290-1304`):
```
0x00000001  TypedThrowsMask           (has trailing ThrownErrorType)
0x0000000E  IsolationMask             (3 bits: 0=none, 2=IsolatedAny, 4=NonIsolatedNonsending)
0x00000010  HasSendingResult
0xFFFF0000  InvertedProtocolMask      (16 bits)
```

Built via runtime calls `swift_getFunctionTypeMetadata{,0,1,2,3}` for the base
shape; `swift_getFunctionTypeMetadataDifferentiable` /
`swift_getFunctionTypeMetadataGlobalActor` for differentiability and global-actor
isolation; `swift_getExtendedFunctionTypeMetadata` for the full feature set
(typed throws, isolation, sending). See [runtime-functions.md](runtime-functions.md).

## TargetTupleTypeMetadata — `Metadata.h:1745`

```
[+0x00]  Kind        = 0x301 (Tuple)
[+0x08]  NumElements → StoredSize  (plain 8-byte count — NOT a flags word)
[+0x10]  Labels      → const char*  (space-separated label list, or null)
[+0x18]  Element[]   (trailing array of { Metadata* Type; StoredSize Offset })
```

**Note:** `NumElements` in the stored metadata is a plain 8-byte count, NOT a
packed flags word. The `TupleTypeFlags` struct (`MetadataValues.h:1478-1518`) is
only used as the *argument* to `swift_getTupleTypeMetadata`:

```
0x0000FFFF  NumElementsMask        (low 16 bits of flags arg = element count)
0x00010000  NonConstantLabelsMask  (labels pointer is heap-allocated, not constant)
```

Built via runtime call `swift_getTupleTypeMetadata(2|3|N)` — see [runtime-functions.md](runtime-functions.md).

## Context descriptors

Source: `Metadata.h` — `TargetContextDescriptor` hierarchy. Emitted by
the compiler into the binary as read-only data; referenced by `$s...Mn`
symbols.

### TargetContextDescriptor (base)

```
[+0x00]  Flags        → ContextDescriptorFlags (u32)
[+0x04]  Parent       → relative ptr to parent context descriptor
```

Flags byte layout (see [metadata-flags.md](metadata-flags.md#contextdescriptorflags)):
- bits 0-4: ContextDescriptorKind (Module=0, Extension=1, Anonymous=2, Protocol=3, OpaqueType=4, Class=16, Struct=17, Enum=18).
- bit 5: hasInvertibleProtocols
- bit 6: isUnique
- bit 7: isGeneric
- bits 16-31: kind-specific flags

### TargetTypeContextDescriptor (adds name + access function)

```
[+0x00]  Flags
[+0x04]  Parent         (rel ptr, 4 bytes)
[+0x08]  Name           (rel ptr to null-terminated utf8, 4 bytes)
[+0x0C]  AccessFunction (rel ptr to the Ma accessor, 4 bytes)
[+0x10]  Fields         (rel ptr to TargetFieldDescriptor, 4 bytes)
[+0x14]  (kind-specific body — NumFields + FieldOffsetVectorOffset for structs)
```

For structs (`TargetStructDescriptor`):
```
[+0x14]  NumFields               (u32)
[+0x18]  FieldOffsetVectorOffset (u32, in words from metadata base)
[+0x1C]  Generic context header (if generic)
[+0x1C+] Generic params + requirements (if generic)
```

### TargetModuleContextDescriptor (Metadata.h:3142, kind = 0)

```
[+0x00]  Flags  (kind = 0)
[+0x04]  Parent  (rel ptr — usually null/0 for top-level module)
[+0x08]  Name    (rel ptr to null-terminated utf8 module name, non-nullable)
```

The runtime's `equalContexts` (Metadata.cpp:2660-2707) walks Parent chains
and compares modules by `strcmp` of their `Name`.

### TargetProtocolDescriptor (Metadata.h context kind = 3)

```
[+0x00]  Flags
[+0x04]  Parent
[+0x08]  Name              (rel ptr)
[+0x0C]  NumReqSig         (u32 — generic req count in "signature")
[+0x10]  NumRequirements   (u32 — # of witness-table entries)
[+0x14]  AssociatedTypeNames (rel ptr to space-separated string, or null)
[+0x18]  GenericRequirementDescriptor[NumReqSig] (12 B each)
[+?]     ProtocolRequirement[NumRequirements]     (8 B each: u32 flags + rel ptr default impl)
```

The `AssociatedTypeNames` string's space-separated words correspond in
iteration order to the `ProtocolRequirement[]` entries whose kind is
`AssociatedTypeAccessFunction` (kind 7). The witness slot index is
`(reqIndex) + WitnessTableFirstRequirementOffset`, where the offset is
**1** (accounting for the parent protocol pointer at slot 0).

### TargetExtensionContextDescriptor

```
[+0x00]  Flags  (kind = 1)
[+0x04]  Parent
[+0x08]  ExtendedContext  (rel ptr to mangled-name string of the extended type)
[+0x0C]  Generic context header (if generic)
```

### TargetAnonymousContextDescriptor

```
[+0x00]  Flags  (kind = 2)
[+0x04]  Parent
[+0x08]  Generic context header (if generic)
[+0x0C+] (mangled-context-name, if HasMangledName kind-specific flag)
```

## TargetProtocolConformanceDescriptor — `Metadata.h:2817`

Emitted per `X: P` conformance in a module. Referenced by witness tables
and enumerated at image load for dynamic conformance lookup.

```
[+0x00]  ProtocolDescriptor      (rel ptr — may be indirect, see flags)
[+0x04]  TypeRef                 (rel ptr — TypeReferenceKind determines shape)
[+0x08]  WitnessTablePattern     (rel ptr — the WT to return, or generator fn)
[+0x0C]  Flags                   (ConformanceFlags, u32)
[+0x10+] (conditional requirements / resilient witnesses / generic WT header, all conditional on flags)
```

The `Flags.TypeMetadataKind` bits select one of four shapes for TypeRef:
- `0x00` DirectTypeDescriptor — rel ptr to type context descriptor
- `0x01` IndirectTypeDescriptor — rel ptr to (pointer to) type context descriptor
- `0x02` DirectObjCClassName — rel ptr to utf8 class name string
- `0x03` IndirectObjCClass — rel ptr to (pointer to) ObjC class object

See `enum class TypeReferenceKind` (MetadataValues.h:489).

## GenericRequirementDescriptor (12 bytes each)

```
[+0x00]  Flags    (u32 — GenericRequirementFlags; kind in low 5 bits)
[+0x04]  Param    (rel ptr to mangled param type name)
[+0x08]  Payload  (rel ptr or inline data, meaning depends on kind)
```

The kind comes from `GenericRequirementKind`:
- 0 Protocol — Payload → ProtocolDescriptor (conformance requirement)
- 1 SameType — Payload → mangled RHS type
- 2 BaseClass — Payload → mangled superclass type
- 3 SameConformance — Payload → ProtocolDescriptor
- 4 SameShape — pack-level requirement
- 5 InvertedProtocols — Payload → inverted-protocols bitmap
- 0x1F Layout — Payload → layout constraint (Class, …)

See [metadata-flags.md](metadata-flags.md#genericrequirementkind).

## ProtocolRequirement (8 bytes each)

```
[+0x00]  Flags                (u32 — ProtocolRequirementFlags; kind in low 4 bits)
[+0x04]  DefaultImplementation (rel ptr, may be null)
```

ProtocolRequirement.Kind values (4-bit enum):
- 0 BaseProtocol
- 1 Method
- 2 Init
- 3 Getter
- 4 Setter
- 5 ReadCoroutine
- 6 ModifyCoroutine
- 7 AssociatedTypeAccessFunction
- 8 AssociatedConformanceAccessFunction

Additional flag bits: `IsInstanceMask = 0x10`, `IsAsyncMask = 0x20`,
`ExtraDiscriminatorMask = 0xFFFF0000`.

## Sanity spot check

- `TypeMetadata::Kind` at offset 0 — confirmed: `Metadata.h:266` declares
  `StoredPointer Kind;` as the first (and only) field of `TargetMetadata<Runtime>`.
- `ValueWitnessTable::flags` at offset 0x50 — confirmed: 8 function
  pointers × 8 bytes = 0x40; then `size` (0x40), `stride` (0x48), then
  `flags` as `uint32` at 0x50; `extraInhabitantCount` (uint32) at 0x54.
  See `ValueWitness.def:188-240` for the ordered list and
  `ValueWitnessTable.h:314-326` for the `_static_assert_layout()` check.
