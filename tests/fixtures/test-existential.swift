// Fixtures for existential container return-value ABI verification.
//
// Swift protocol existentials (`any P`) use an Opaque Existential Container
// with this layout on ARM64:
//
//   offset  0  [inline value buffer — 3 words / 24 bytes]
//   offset 24  [type metadata pointer — 1 word]
//   offset 32  [witness table pointer — 1 word per protocol]
//
// Because this is 5 words (40 bytes) it cannot fit in the x0-x3 return
// registers, so Swift passes the caller-allocated buffer in x8 and the
// function writes the container to `[x8]`.

import Foundation

// Returns any Hashable — a value-type payload (Int) that fits in the
// 3-word inline buffer, so the buffer holds the value directly rather
// than a pointer to a heap box.
public func makeHashableInt() -> any Hashable {
    return 42
}

// Returns any Hashable wrapping a String.
// Small Swift Strings (≤15 UTF-8 bytes) fit in 2 words, so this is still
// an inline-buffer container.
public func makeHashableString() -> any Hashable {
    return "hi"
}

// ── inline-vs-boxed existential storage ──────────────────────────────
//
// Swift decides inline storage with a flag in the value witness table
// (IsNonInline, bit 17 of the flags word — swift-source/include/swift/ABI/
// MetadataValues.h:171), not with a size comparison. A type can be small and
// still be boxed: inline storage also requires the type to be bitwise-takable,
// which a weak reference is not.

public final class Box { public init() {} }

/// Three words, but holds a weak reference — small enough for the inline
/// buffer by size, yet not bitwise-takable.
public struct SmallButNotBitwiseTakable {
    public weak var ref: Box?
    public var a: Int = 0
    public init(ref: Box?) { self.ref = ref }
}

/// Three words and trivially movable — genuinely inline.
@frozen public struct ThreeWordsTrivial {
    public var a: Int, b: Int, c: Int
    public init(a: Int, b: Int, c: Int) { self.a = a; self.b = b; self.c = c }
}

/// Four words — too big for the inline buffer regardless of triviality.
@frozen public struct FourWordsTrivial {
    public var a: Int, b: Int, c: Int, d: Int
    public init(a: Int, b: Int, c: Int, d: Int) { self.a = a; self.b = b; self.c = c; self.d = d }
}

// ── boxed existential payloads ───────────────────────────────────────
//
// A payload that is not stored inline lives in a heap box allocated by
// `swift_allocBox`; the container's first buffer word holds the HeapObject*
// and the remaining two words are unused. These fixtures make both halves of
// that contract observable from TypeScript: `callProbe` reads the payload
// back through the witness table (so a mis-encoded box surfaces as a wrong
// answer or a crash rather than passing silently), and `Counted` makes the
// box's release observable.

public protocol Probe {
    func probe() -> Int
}

public func callProbe(_ p: any Probe) -> Int {
    return p.probe()
}

/// Boxed because it is four words — too large for the 24-byte buffer even
/// though every field is trivial.
extension FourWordsTrivial: Probe {
    public func probe() -> Int { a + b + c + d }
}

public func makeFourWordsTrivial(_ base: Int) -> FourWordsTrivial {
    return FourWordsTrivial(a: base, b: base + 1, c: base + 2, d: base + 3)
}

/// Boxed because it holds a weak reference — small enough by size, but not
/// bitwise-takable. `probe()` reports whether the referent is still alive,
/// which a byte-copy into the wrong storage would not preserve.
extension SmallButNotBitwiseTakable: Probe {
    public func probe() -> Int { ref == nil ? -1 : a }
}



/// Counts its own deallocation so a test can prove the container's destroy
/// released the box rather than leaking it.
public final class Counted {
    public static var deinits = 0
    public init() {}
    deinit { Counted.deinits += 1 }
}

public func countedDeinits() -> Int { return Counted.deinits }


/// Four words AND non-trivial: boxed, and its destroy must run the release of
/// `ref` rather than just freeing bytes.
@frozen public struct StrongRefFour: Probe {
    public var ref: Counted
    public var a: Int, b: Int, c: Int
    public init(ref: Counted, a: Int, b: Int, c: Int) {
        self.ref = ref; self.a = a; self.b = b; self.c = c
    }
    public func probe() -> Int { a + b + c }
}



/// Ground truth for the boxed container layout: Swift builds the container
/// itself here, so a TS-built one can be compared against it word for word.
public func makeProbeFourWords(_ base: Int) -> any Probe {
    return makeFourWordsTrivial(base)
}

public func makeThreeWordsTrivial(_ base: Int) -> ThreeWordsTrivial {
    return ThreeWordsTrivial(a: base, b: base + 1, c: base + 2)
}

// Class-typed parameters and returns would need class mangling at the call
// boundary, which is not what these tests are about. The fixture composes the
// values itself and exposes only Int-in / struct-out entry points.

/// Referents kept alive on the Swift side so a weak field has something to
/// point at for the duration of a test. `releaseKeepAlive` ends that.
private var keepAlive: [AnyObject] = []
public func releaseKeepAlive() { keepAlive.removeAll() }

public func makeSmallNotBitwiseTakable(_ a: Int) -> SmallButNotBitwiseTakable {
    let b = Box()
    keepAlive.append(b)
    var v = SmallButNotBitwiseTakable(ref: b)
    v.a = a
    return v
}

/// The returned value holds the only strong reference to a fresh `Counted`,
/// so its deinit fires exactly when the last copy of the struct is destroyed.
public func makeStrongRefFour(_ base: Int) -> StrongRefFour {
    return StrongRefFour(ref: Counted(), a: base, b: base + 1, c: base + 2)
}

/// An instance method taking `any Probe`, so the instance-method dispatcher
/// (not just the free-function path) can be exercised with a boxed payload.
@frozen public struct ProbeCaller {
    public var bias: Int
    public init(bias: Int) { self.bias = bias }
    public func call(_ p: any Probe) -> Int { return p.probe() + bias }
}

// ── protocol composition (`any P & Q`) ───────────────────────────────
//
// Protocol order in a composition is not source order: Swift canonicalizes it
// (`canonicalizeProtocols` in lib/AST/Type.cpp:1759 sorts by
// `TypeDecl::compare`, Decl.cpp:5692 — module real name, then base name). The
// names here are chosen so source order and canonical order disagree.

public protocol Zeta { func zeta() -> Int }
public protocol Alpha { func alpha() -> Int }

@frozen public struct Composed: Zeta, Alpha {
    public var v: Int
    public init(v: Int) { self.v = v }
    public func zeta() -> Int { v * 10 }
    public func alpha() -> Int { v + 1 }
}

/// Swift builds the container, so the witness-table order it writes is the
/// ground truth a TS-built container has to match.
public func makeComposed(_ v: Int) -> any Zeta & Alpha {
    return Composed(v: v)
}

/// Reads through both witnesses, so a swapped pair gives a wrong answer
/// instead of passing silently: alpha() is v+1 and zeta() is v*10.
public func callComposed(_ x: any Zeta & Alpha) -> Int {
    return x.alpha() * 1000 + x.zeta()
}

/// Instance-method form, so the composition can be driven through the
/// param-plan dispatcher the way a generated wrapper would.
@frozen public struct ComposedCaller {
    public var bias: Int
    public init(bias: Int) { self.bias = bias }
    public func call(_ x: any Zeta & Alpha) -> Int {
        return x.alpha() * 1000 + x.zeta() + bias
    }
}

/// Concrete-typed form of `makeComposed`, for building a container from TS.
public func makeComposedValue(_ v: Int) -> Composed { return Composed(v: v) }

// ── `Any` ────────────────────────────────────────────────────────────
//
// `Any` is an existential with no protocol requirements, so its container has
// no witness-table words at all: buffer + metadata, 4 words / 32 bytes.

public func makeAnyInt(_ v: Int) -> Any { return v }

/// Reads the payload back out by dynamic cast, so a container whose metadata
/// word is wrong fails the cast rather than returning a plausible number.
public func unwrapAnyInt(_ x: Any) -> Int { return (x as? Int) ?? -1 }

/// Non-inline payload through `Any`, to exercise the box path with zero
/// witness tables.
public func unwrapAnyFourWords(_ x: Any) -> Int {
    guard let v = x as? FourWordsTrivial else { return -1 }
    return v.a + v.b + v.c + v.d
}

/// A boxed, non-trivial existential result: the container Swift hands back
/// owns the only strong reference to a fresh `Counted`, so whether the TS side
/// destroys the container is observable.
public func makeProbeStrongRefFour(_ base: Int) -> any Probe {
    return StrongRefFour(ref: Counted(), a: base, b: base + 1, c: base + 2)
}

extension ThreeWordsTrivial: Probe {
    public func probe() -> Int { a + b + c }
}

public func makeProbeThreeWords(_ base: Int) -> any Probe {
    return ThreeWordsTrivial(a: base, b: base + 1, c: base + 2)
}

// ── existential layouts that are NOT the opaque container ────────────
//
// `any P` is not one layout. These fixtures make the differences measurable:
// what Swift actually writes for each shape, so the packer can refuse the ones
// it does not implement instead of building a 40-byte opaque container where
// the callee expects something else.

public protocol ClassBound: AnyObject { func cb() -> Int }
public final class CBImpl: ClassBound {
    public var v: Int
    public init(v: Int) { self.v = v }
    public func cb() -> Int { v }
}
public func makeClassBound(_ v: Int) -> any ClassBound { return CBImpl(v: v) }

public struct MyError: Error { public var code: Int; public init(code: Int) { self.code = code } }
public func makeError(_ c: Int) -> any Error { return MyError(code: c) }

/// `Sendable` is a marker protocol. Whether it takes a witness-table word is
/// the question this answers.
public func makeProbeSendable(_ v: Int) -> any Probe & Sendable {
    return ThreeWordsTrivial(a: v, b: v + 1, c: v + 2)
}
extension ThreeWordsTrivial: @unchecked Sendable {}

/// An initializer taking `any Probe`. Initializers take an indirect parameter
/// at +1 and consume it, unlike functions — this is what pins that.
@frozen public struct Holder {
    public let p: any Probe
    public init(_ p: any Probe) { self.p = p }
    public func probe() -> Int { p.probe() }
}

// ── invoking a SYNTHESIZED conformance through Swift ────────
//
// A synthesized witness table can be non-null, correctly ordered, and still
// wrong — nothing about inspecting the pointer proves Swift can dispatch
// through it. These take the conformance as an existential, so the call goes
// through the witness table exactly as it would for a compiler-emitted one.

public func hashOfAnyHashable(_ x: any Hashable) -> Int {
    x.hashValue
}

public func anyHashableEquals(_ a: any Hashable, _ b: any Hashable) -> Bool {
    // `==` is not available on two `any Hashable` operands, so go through
    // `AnyHashable`, which boxes each one and dispatches to the SAME witness.
    AnyHashable(a) == AnyHashable(b)
}
