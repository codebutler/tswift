# Metadata flags, enums, bit layouts

Source: `../swift-source/include/swift/ABI/MetadataValues.h` (3067 lines) +
`MetadataKind.def` + `ValueWitness.def`. Swift 6.3.

## MetadataKind — the Kind word at metadata offset 0

Source: `include/swift/ABI/MetadataKind.def` + `MetadataValues.h:100`.

Encoded as a 32-bit (or pointer-wide, treated as 32-bit) value. For class
metadata, Kind IS the isa pointer, so class values are always larger
than `LastEnumeratedMetadataKind = 0x7FF`.

```
Kind bits:
  0x400  MetadataKindIsNonType       ← set for heap-local variables, errors, tasks, jobs
  0x200  MetadataKindIsNonHeap       ← set for value types; clear for class metadata
  0x100  MetadataKindIsRuntimePrivate ← compiler can't statically emit these
```

| Kind                | Value  | Notes                                  |
|---------------------|--------|----------------------------------------|
| Class               | 0x0    | Also looks like an isa pointer         |
| Struct              | 0x200  | NonHeap                                |
| Enum                | 0x201  | NonHeap                                |
| Optional            | 0x202  | NonHeap (separate kind from Enum for fast path) |
| ForeignClass        | 0x203  | NonHeap (e.g. CoreFoundation types)    |
| ForeignReferenceType| 0x204  | NonHeap (imported C++ ref types)       |
| Opaque              | 0x300  | NonHeap + RuntimePrivate               |
| Tuple               | 0x301  | NonHeap + RuntimePrivate               |
| Function            | 0x302  | NonHeap + RuntimePrivate               |
| Existential         | 0x303  | NonHeap + RuntimePrivate               |
| Metatype            | 0x304  | NonHeap + RuntimePrivate               |
| ObjCClassWrapper    | 0x305  | NonHeap + RuntimePrivate               |
| ExistentialMetatype | 0x306  | NonHeap + RuntimePrivate               |
| ExtendedExistential | 0x307  | NonHeap + RuntimePrivate               |
| FixedArray          | 0x308  | NonHeap + RuntimePrivate               |
| HeapLocalVariable   | 0x400  | NonType                                |
| HeapGenericLocalVariable | 0x500 | NonType + RuntimePrivate           |
| ErrorObject         | 0x501  | NonType + RuntimePrivate               |
| Task                | 0x502  | NonType + RuntimePrivate               |
| Job                 | 0x503  | NonType + RuntimePrivate               |

Forward-compat rule: anything above `0x7FF` means "this is a class, the
Kind word is an isa pointer" (see `getEnumeratedMetadataKind` inline helper).

## ValueWitnessFlags — the VWT flags word at offset 0x50

Source: `MetadataValues.h:159-320` (`TargetValueWitnessFlags`).

```
0x0000_00FF  AlignmentMask         ← align - 1 (e.g. 0x07 means 8-byte aligned)
0x0001_0000  IsNonPOD              ← type needs destroy / copy init
0x0002_0000  IsNonInline           ← too big for 3-word ValueBuffer; heap-boxed
0x0008_0000  HasSpareBits          ← binary representation has unused bits
0x0010_0000  IsNonBitwiseTakable   ← take is not memcpy (e.g. weak refs)
0x0020_0000  HasEnumWitnesses      ← VWT is actually a TargetEnumValueWitnessTable
0x0040_0000  Incomplete            ← still being initialized
0x0080_0000  IsNonCopyable         ← `~Copyable` type, Swift 5.9+
0x0100_0000  IsNonBitwiseBorrowable ← Swift 6 Atomic/Mutex
0x0200_0000  IsAddressableForDependencies ← lifetime-dependency in safe-interop
```

`MaxNumExtraInhabitants = 0x7FFF_FFFF` — max value of the XI count word.

### Useful derived predicates

```
isInlineStorage()      = !(flags & IsNonInline)
isPOD()                = !(flags & IsNonPOD)
isBitwiseTakable()     = !(flags & IsNonBitwiseTakable)
isBitwiseBorrowable()  = isBitwiseTakable() && !(flags & IsNonBitwiseBorrowable)
isCopyable()           = !(flags & IsNonCopyable)
hasEnumWitnesses()     = (flags & HasEnumWitnesses) != 0
getAlignmentMask()     = flags & 0xFF
getAlignment()         = (flags & 0xFF) + 1
```

## ContextDescriptorKind — low 5 bits of flags word (0x1F mask)

Source: `MetadataValues.h:1815`.

```
0   Module
1   Extension
2   Anonymous
3   Protocol
4   OpaqueType
16  Class        ← Type_First
17  Struct
18  Enum
31  (Type_Last)
```

## ContextDescriptorFlags — first u32 word of every context descriptor

Source: `MetadataValues.h:1849`.

```
bits 0-4   ContextDescriptorKind (0x1F mask)
bit  5     hasInvertibleProtocols  (0x20)
bit  6     isUnique                (0x40)
bit  7     isGeneric               (0x80)
bits 8-15  (unused)
bits 16-31 KindSpecificFlags       (upper 16 bits)
```

### TypeContextDescriptorFlags (kind-specific part, upper 16 bits)

Source: `MetadataValues.h:1933`.

```
Common:
  bits 0-1  MetadataInitialization  (0=None, 1=Singleton, 2=Foreign)
  bit  2    HasImportInfo
  bit  3    HasCanonicalMetadataPrespecializations  (or singleton-metadata pointer on non-generic types)
  bit  4    HasLayoutString

Class-only (bits 6-15):
  bit  6    HasDefaultOverrideTable
  bit  7    IsActor
  bit  8    IsDefaultActor
  bits 9-11 ResilientSuperclassReferenceKind (TypeReferenceKind)
  bit  12   AreImmediateMembersNegative
  bit  13   HasResilientSuperclass
  bit  14   HasOverrideTable
  bit  15   HasVTable
```

## ConformanceFlags — in ProtocolConformanceDescriptor (offset 0x0C)

Source: `MetadataValues.h:749`.

```
bits 0-2   UnusedLowBits
bits 3-5   TypeMetadataKind  (TypeReferenceKind — see below)
bit  6     IsRetroactive
bit  7     IsSynthesizedNonUnique
bits 8-15  NumConditionalRequirements
bit  16    HasResilientWitnesses
bit  17    HasGenericWitnessTable
bit  18    IsConformanceOfProtocol
bit  19    HasGlobalActorIsolation
bits 24-31 NumConditionalPackDescriptors
```

### TypeReferenceKind (3-bit field)

Source: `MetadataValues.h:489`.

```
0x00  DirectTypeDescriptor      ← rel ptr to the type context descriptor
0x01  IndirectTypeDescriptor    ← rel ptr to a pointer-to-type-context-descriptor
0x02  DirectObjCClassName       ← rel ptr to a null-terminated class-name string
0x03  IndirectObjCClass         ← rel ptr to a Class object variable
```

## GenericRequirementKind — low 5 bits of GenericRequirementFlags

Source: `MetadataValues.h:2302`.

```
0     Protocol          ← RHS is a ProtocolDescriptor (conformance req)
1     SameType          ← RHS is a mangled type name
2     BaseClass         ← RHS is a mangled superclass name
3     SameConformance   ← derived from another same-type or base-class req
4     SameShape         ← pack size equality
5     InvertedProtocols ← anti-requirement
0x1F  Layout            ← Payload is a layout kind (Class=0, ...)
```

## GenericRequirementFlags — first u32 of GenericRequirementDescriptor

Source: `MetadataValues.h:2324`.

```
bits 0-4  Kind                (GenericRequirementKind, 0x1F mask)
bit  5    isPackRequirement   (0x20)
bit  7    hasKeyArgument      (0x80 — stored in metadata's generic args)
bit  8    isValueRequirement  (0x100)
```

## ProtocolRequirementFlags — per-requirement flags

Source: `MetadataValues.h:621`.

```
bits 0-3    Kind (4-bit):
              0 BaseProtocol
              1 Method
              2 Init
              3 Getter
              4 Setter
              5 ReadCoroutine
              6 ModifyCoroutine
              7 AssociatedTypeAccessFunction
              8 AssociatedConformanceAccessFunction
bit  4      IsInstanceMask        (0x10)
bit  5      IsAsyncMask           (0x20)
bits 16-31  ExtraDiscriminator    (ptrauth discriminator bump)
```

Used to find the slot index of a
kind=7 requirement inside a protocol's `ProtocolRequirement[]` array.

Special constants for associated-type encoding:
- `AssociatedTypeMangledNameBit = 0x01` — set on a witness slot value to
  indicate it's a mangled name string rather than a direct metadata pointer.
- `AssociatedTypeInProtocolContextByte = 0xFF` — first byte of a mangled
  name string indicates the type is relative to the protocol's context,
  not the conforming type's.

## ProtocolDescriptorFlags — first u32 of a ProtocolDescriptor

Source: `MetadataValues.h:538`.

```
bit  0      IsSwift
bit  1      ClassConstraint         (0 = class-only, 1 = any type)  ← polarity inverted vs. ObjC
bits 2-5    DispatchStrategyMask    (e.g. Swift = 1, ObjC = 0)
bits 6-9    SpecialProtocolMask     (0=None, 1=Error)
bit  10     IsResilient
bits 16-31  ObjC-reserved
```

## MetadataState — returned by `swift_get*Metadata` as part of MetadataResponse

Source: `MetadataValues.h:2498` (approximate location of enum).

```
Complete           = 0x00  ← fully initialized, safe for any use
NonTransitiveComplete = 0x01 ← direct use OK, but transitive refs may not be
LayoutComplete     = 0x3F  ← size/alignment/VWT known, but not all ivars/members
Abstract           = 0xFF  ← shell only; use swift_checkMetadataState before use
```

`MetadataRequest` combines a target `MetadataState` (as a byte) with flag
bits like `IsNonBlocking = 0x100` — see the source for the full encoding.
`0` is "complete, and wait for it".

## Sanity spot check

- `MetadataKind::Struct == 0x200` — confirmed: `MetadataKindIsNonHeap = 0x200`
  and `NOMINALTYPEMETADATAKIND(Struct, 0 | MetadataKindIsNonHeap)` in
  `MetadataKind.def:44`.
- `ValueWitnessFlags::IsNonPOD == 0x00010000` — confirmed in
  `MetadataValues.h:170`.
- `GenericRequirementKind::SameType == 1` — confirmed in
  `MetadataValues.h:2305`.
