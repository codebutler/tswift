# Existential containers

Source: `../swift-source/include/swift/Runtime/ExistentialContainer.h` +
`../swift-source/include/swift/ABI/Metadata.h:1931` (TargetExistentialTypeMetadata) +
`../swift-source/lib/IRGen/GenExistential.cpp` (how the compiler lowers
`any Protocol` values).

An **existential container** is the runtime representation of an
`any Protocol` value — the box Swift uses to hold a value whose concrete
type is only known to conform to some protocol(s).

There are two shapes depending on whether the protocol has a class
constraint (`AnyObject`, `@objc protocol`, …).

## Opaque existential container — `any Protocol` (non-class)

5-word layout on 64-bit. Source: `ExistentialContainer.h:22`.

```cpp
template <typename Runtime>
struct TargetOpaqueExistentialContainer {
  TargetValueBuffer<Runtime> Buffer;        // 3 words at [+0x00..0x17]
  ConstTargetMetadataPointer<Runtime, ...> Type;  // [+0x18]  type metadata
  // followed by WitnessTable*[] inline at [+0x20..]
};
```

Memory layout:

```
[+0x00]  ValueBuffer[0]    ← inline value storage, or a box ptr
[+0x08]  ValueBuffer[1]
[+0x10]  ValueBuffer[2]
[+0x18]  Type              ← pointer to Metadata of the held value's concrete type
[+0x20]  WitnessTable[0]   ← one pointer per conformed protocol
[+0x28]  WitnessTable[1]
  ...
```

### Inline vs. boxed

The 3-word `ValueBuffer` can hold the value **inline** if:
- The concrete type's size ≤ 3 * 8 = 24 bytes AND
- Its alignment ≤ 16 bytes (alignof(ValueBuffer)) AND
- It's bitwise-takable (VWT flags: `!IsNonBitwiseTakable`).

If any of those fail, the buffer stores a **heap-allocated "box"**
pointer (specifically, `ValueBuffer[0]` = HeapObject ptr, rest
undefined). The box itself wraps a value in the standard HeapObject
layout + the value data. This is a copy-on-write boundary: changing a
boxed existential invokes `swift_makeBoxUnique` first.

Which case you're in is determined by the VWT, not by inspecting the
container itself. The `TargetOpaqueExistentialContainer::isValueInline()`
helper (defined in `Metadata.cpp`, not inline in the header) walks the
type's VWT to decide.

### Multi-protocol existentials

For `any Foo & Bar`, the container has TWO witness tables:

```
[+0x00..0x17] Buffer
[+0x18]       Type
[+0x20]       WitnessTable for Foo
[+0x28]       WitnessTable for Bar
```

Size of the container is `4 * 8 + numProtocols * 8` = 32 bytes + 8 per
protocol. A 3-protocol existential is 56 bytes.

## Class existential container — `any AnyObject-constrained`

3-word layout. Source: `ExistentialContainer.h:77`.

```cpp
template <typename ContainedValue>
struct ClassExistentialContainerImpl {
  ContainedValue Value;            // [+0x00]  class pointer
  // followed by WitnessTable*[] inline
};
using ClassExistentialContainer = ClassExistentialContainerImpl<void *>;
```

Memory layout:

```
[+0x00]  Value              ← class instance pointer (no separate metadata pointer)
[+0x08]  WitnessTable[0]    ← conformance tables
[+0x10]  WitnessTable[1]
  ...
```

Why no metadata pointer? Class metadata IS the isa — `*Value` itself
yields the metadata for free, so storing it twice would be redundant.
The class existential is only 3 words for a single protocol (`any
Foo & AnyObject`) — matches the Obj-C `id<Foo>` representation for
interop.

### Weak / unowned variants

```cpp
using WeakClassExistentialContainer = ClassExistentialContainerImpl<WeakReference>;
using UnownedClassExistentialContainer = ClassExistentialContainerImpl<UnownedReference>;
```

`WeakReference` and `UnownedReference` are small Swift-runtime-managed
structs that may expand the Value slot beyond a single word — see
`HeapObject.h`.

## TargetExistentialTypeMetadata

Source: `Metadata.h:1931`. This is the **TYPE** of an existential (for
reflection, as-casts, etc.) — distinct from the container above, which
is the value.

```
[+0x00]  Kind                  = 0x303 (Existential)
[+0x08]  Flags                 (ExistentialTypeFlags — class constraint, has superclass, special protocol)
[+0x0C]  NumProtocols          (u32)
[+0x10]  superclassConstraint  (optional; only if flags say so)
[+0x10+] ProtocolDescriptorRef[NumProtocols]
```

`ProtocolDescriptorRef` is a 1-word value that can be either a direct
pointer to a Swift `ProtocolDescriptor` or, on tagged platforms, a
reference to an ObjC `Protocol*`.

## Calling a method on an existential

Given a `any View` value and a method `View.foo() -> Bar`:

1. Read the concrete type metadata from `container[+0x18]` (opaque) or
   `container[+0x00]->isa` (class).
2. Read the witness table for `View` from `container[+0x20]` (opaque)
   or `container[+0x08]` (class).
3. Project the value pointer: for a non-POD inline existential, this is
   `&container[+0x00]`; for a boxed existential, the box's value region;
   for a class existential, `container[+0x00]` itself.
4. Call `witnessTable[foo-slot-index]` with `self = projected value`,
   conformance-specific args, and the method's normal args.

The compiler emits this sequence at every method call site on an
existential.

## Sanity spot check

- Opaque existential = 3-word Buffer + Type + WTs — confirmed:
  `ExistentialContainer.h:22-33`.
- Class existential = single Value word + WTs (no separate Type) —
  confirmed: `ExistentialContainer.h:77-93` (note no `Type` field).
- Existential metadata Kind = `0x303` — confirmed:
  `MetadataKind.def:68`, `METADATAKIND(Existential, 3 | RuntimePrivate
  | NonHeap)` = `0x300 | 3` = `0x303`.
