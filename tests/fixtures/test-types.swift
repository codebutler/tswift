// Compile: swiftc -emit-library test-types.swift -o libtest-types.dylib -module-name testtypes

public func add(_ a: Int, _ b: Int) -> Int { a + b }
public func multiply(_ a: Double, _ b: Double) -> Double { a * b }
public func negate(_ x: Bool) -> Bool { !x }
public func doNothing() {}
public func identity(_ x: Int) -> Int { x }
public func addFloat(_ a: Float, _ b: Float) -> Float { a + b }
public func takeInt(_ x: Int) {}
public func intToBool(_ x: Int) -> Bool { true }
public func boolToInt(_ x: Bool) -> Int { 0 }
public func twoInts(_ a: Int, _ b: Int) {}
public func intAndBool(_ a: Int, _ b: Bool) {}
public func threeInts(_ a: Int, _ b: Int, _ c: Int) -> Int { 0 }
public func getInt() -> Int { 0 }
public func getBool() -> Bool { true }

@frozen public struct Counter {
    public var count: Int
    public init(count: Int) { self.count = count }

    public func incremented() -> Counter {
        Counter(count: count + 1)
    }

    public func adding(_ n: Int) -> Counter {
        Counter(count: count + n)
    }

    public func value() -> Int {
        count
    }
}

public enum MathError: Error {
    case divisionByZero
    case outOfRange
}

public func throwingDivide(_ a: Int, _ b: Int) throws -> Int {
    guard b != 0 else { throw MathError.divisionByZero }
    return a / b
}

public func neverThrows(_ x: Int) throws -> Int {
    return x * 2
}

public func alwaysThrows() throws -> Int {
    throw MathError.outOfRange
}

@frozen public struct Vec2 {
    public var x: Double
    public var y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y }

    public func length() -> Double {
        (x * x + y * y).squareRoot()
    }

    public func scaled(by factor: Double) -> Vec2 {
        Vec2(x: x * factor, y: y * factor)
    }
}

// ── register-exhaustion and stack-spill fixtures ──────────────────────
//
// AAPCS64 passes the first eight integer arguments in x0-x7 and the first
// eight floating-point arguments in d0-d7; anything beyond that spills to the
// stack (swift-source/docs/ABI/CallingConventionSummary.rst). These exercise
// each bank past its limit, and the mixed case where the two banks fill
// independently, so a lowering bug shows up as a wrong sum rather than as a
// crash.
//
// Each returns a weighted sum so that a mis-ordered or dropped argument
// produces a different number — a plain sum would hide a transposition.

public func tenInts(
    _ a: Int, _ b: Int, _ c: Int, _ d: Int, _ e: Int,
    _ f: Int, _ g: Int, _ h: Int, _ i: Int, _ j: Int
) -> Int {
    a * 1 + b * 10 + c * 100 + d * 1_000 + e * 10_000
        + f * 100_000 + g * 1_000_000 + h * 10_000_000
        + i * 100_000_000 + j * 1_000_000_000
}

public func tenDoubles(
    _ a: Double, _ b: Double, _ c: Double, _ d: Double, _ e: Double,
    _ f: Double, _ g: Double, _ h: Double, _ i: Double, _ j: Double
) -> Double {
    a * 1 + b * 10 + c * 100 + d * 1_000 + e * 10_000
        + f * 100_000 + g * 1_000_000 + h * 10_000_000
        + i * 100_000_000 + j * 1_000_000_000
}

/// Both banks past their limit at once. The integer and floating-point
/// argument registers fill independently, so a lowering that counts a single
/// combined index spills the wrong arguments.
public func mixedOverflow(
    _ i0: Int, _ d0: Double, _ i1: Int, _ d1: Double,
    _ i2: Int, _ d2: Double, _ i3: Int, _ d3: Double,
    _ i4: Int, _ d4: Double, _ i5: Int, _ d5: Double,
    _ i6: Int, _ d6: Double, _ i7: Int, _ d7: Double,
    _ i8: Int, _ d8: Double, _ i9: Int, _ d9: Double
) -> Double {
    let ints = i0 + i1 * 2 + i2 * 3 + i3 * 4 + i4 * 5
        + i5 * 6 + i6 * 7 + i7 * 8 + i8 * 9 + i9 * 10
    let doubles = d0 + d1 * 2 + d2 * 3 + d3 * 4 + d4 * 5
        + d5 * 6 + d6 * 7 + d7 * 8 + d8 * 9 + d9 * 10
    return Double(ints) * 1000 + doubles
}

/// Narrow integers, which occupy a full register each but must be
/// sign/zero-extended correctly.
public func narrowMix(_ a: Int8, _ b: UInt8, _ c: Int16, _ d: UInt16, _ e: Int32, _ f: UInt32) -> Int {
    Int(a) + Int(b) * 10 + Int(c) * 100 + Int(d) * 1_000 + Int(e) * 10_000 + Int(f) * 100_000
}

// ── aggregate return fixtures ────────────────────────────────────────
//
// Swift returns a loadable value directly, split across x0-x7 / d0-d7, and
// falls back to an indirect return through x8 when it does not fit
// (swift-source/docs/ABI/CallingConventionSummary.rst — x8 is the "indirect
// result location register"). These bracket that boundary so the exact
// threshold is measured rather than assumed.
//
// Each field is distinct so a mis-ordered or truncated return is visible.

public func pairInts() -> (Int, Int) { (0x1111, 0x2222) }
public func fourInts() -> (Int, Int, Int, Int) { (0x1111, 0x2222, 0x3333, 0x4444) }
public func fiveInts() -> (Int, Int, Int, Int, Int) {
    (0x1111, 0x2222, 0x3333, 0x4444, 0x5555)
}
public func eightInts() -> (Int, Int, Int, Int, Int, Int, Int, Int) {
    (1, 2, 3, 4, 5, 6, 7, 8)
}
public func nineInts() -> (Int, Int, Int, Int, Int, Int, Int, Int, Int) {
    (1, 2, 3, 4, 5, 6, 7, 8, 9)
}

/// A homogeneous floating-point aggregate — AAPCS64 returns these in
/// consecutive d-registers rather than the integer bank.
public func pairDoubles() -> (Double, Double) { (1.5, 2.5) }
public func fourDoubles() -> (Double, Double, Double, Double) { (1.5, 2.5, 3.5, 4.5) }

/// Past the four-element HFA limit: no longer a homogeneous aggregate.
public func fiveDoubles() -> (Double, Double, Double, Double, Double) {
    (1.5, 2.5, 3.5, 4.5, 5.5)
}

// ── indirect-parameter and throwing-convention fixtures ───────────────

/// A struct too large to pass in registers. Swift passes loadable values
/// directly up to a point and by address beyond it; this brackets that for
/// parameters, the mirror of the aggregate-return fixtures above.
@frozen public struct BigStruct {
    public var a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int
    public init(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int) {
        self.a = a; self.b = b; self.c = c; self.d = d
        self.e = e; self.f = f; self.g = g; self.h = h
    }
}

@frozen public struct SmallStruct {
    public var a: Int, b: Int
    public init(a: Int, b: Int) { self.a = a; self.b = b }
}

public func takeBig(_ s: BigStruct) -> Int { s.a + s.h }
public func takeSmall(_ s: SmallStruct) -> Int { s.a + s.b }

/// Throwing functions get an error register in addition to their result. This
/// pins which one on this toolchain.
public enum FixtureError: Error { case boom }
public func throwsWhenTrue(_ shouldThrow: Bool) throws -> Int {
    if shouldThrow { throw FixtureError.boom }
    return 42
}

@frozen public struct FourWord {
    public var a: Int, b: Int, c: Int, d: Int
    public init(a: Int, b: Int, c: Int, d: Int) { self.a = a; self.b = b; self.c = c; self.d = d }
}
@frozen public struct FiveWord {
    public var a: Int, b: Int, c: Int, d: Int, e: Int
    public init(a: Int, b: Int, c: Int, d: Int, e: Int) {
        self.a = a; self.b = b; self.c = c; self.d = d; self.e = e
    }
}
public func takeFour(_ s: FourWord) -> Int { s.a + s.d }
public func takeFive(_ s: FiveWord) -> Int { s.a + s.e }

// ── free functions over Swift.String ────────────────────────
//
// `SwiftModule.func` must lower String parameters and results, not just
// scalars. These cover both directions plus a mixed signature, and the
// byte-count reader proves the String arrived whole rather than truncated at
// the 15-byte small-string boundary.

public func stringByteCount(_ s: String) -> Int { s.utf8.count }

public func joinStrings(_ a: String, _ b: String) -> String { a + b }

public func repeatString(_ s: String, _ times: Int) -> String {
    String(repeating: s, count: times)
}

public func describeMixed(_ label: String, _ n: Int, _ d: Double) -> String {
    "\(label):\(n):\(d)"
}

// ── free functions returning structs ────────────────────────
//
// Swift returns a loadable struct of up to four words in x0-x3 and anything
// larger through the indirect-result register x8. Both shapes are here so the
// lowering is exercised on each side of that boundary rather than only the
// convenient one.

public func makeFour(_ a: Int, _ b: Int, _ c: Int, _ d: Int) -> FourWord {
    FourWord(a: a, b: b, c: c, d: d)
}

public func makeFive(_ a: Int, _ b: Int, _ c: Int, _ d: Int, _ e: Int) -> FiveWord {
    FiveWord(a: a, b: b, c: c, d: d, e: e)
}

public func bumpFour(_ s: FourWord) -> FourWord {
    FourWord(a: s.a + 1, b: s.b + 1, c: s.c + 1, d: s.d + 1)
}

public func bumpFive(_ s: FiveWord) -> FiveWord {
    FiveWord(a: s.a + 1, b: s.b + 1, c: s.c + 1, d: s.d + 1, e: s.e + 1)
}

// ── float arguments alongside non-scalar returns ────────────
//
// The struct-return and throwing thunks forward the integer bank by shifting
// x2..x7 into x0..x5 and never touch d0-d7 — so a Double argument is already
// in the register the callee reads. These pin that, in each of the three
// shapes that were previously refused.

public func scaleFour(_ s: FourWord, _ factor: Double) -> FourWord {
    FourWord(a: Int(Double(s.a) * factor), b: Int(Double(s.b) * factor),
             c: Int(Double(s.c) * factor), d: Int(Double(s.d) * factor))
}

public func scaleFive(_ s: FiveWord, _ factor: Double) -> FiveWord {
    FiveWord(a: Int(Double(s.a) * factor), b: Int(Double(s.b) * factor),
             c: Int(Double(s.c) * factor), d: Int(Double(s.d) * factor),
             e: Int(Double(s.e) * factor))
}

public func formatDouble(_ label: String, _ d: Double) -> String { "\(label)=\(d)" }

public func divideThrowing(_ a: Double, _ b: Double) throws -> Int {
    guard b != 0 else { throw MathError.divisionByZero }
    return Int(a / b)
}

// ── exhausted integer register bank ─────────────────────────
//
// ARM64 passes eight integer arguments in x0-x7; the ninth onward go on the
// stack. These take more than eight so the thunk has to spill, and each
// returns a struct built from the LAST arguments — a lowering that drops the
// spilled ones returns zeros in exactly those fields.

public func makeFiveFrom10(
    _ a: Int, _ b: Int, _ c: Int, _ d: Int, _ e: Int,
    _ f: Int, _ g: Int, _ h: Int, _ i: Int, _ j: Int
) -> FiveWord {
    FiveWord(a: f, b: g, c: h, d: i, e: j)
}

public func makeFourFrom8(
    _ a: Int, _ b: Int, _ c: Int, _ d: Int,
    _ e: Int, _ f: Int, _ g: Int, _ h: Int
) -> FourWord {
    FourWord(a: e, b: f, c: g, d: h)
}

/// Eighteen integer arguments — past the sixteen the widest thunk forwards.
/// Exists so the refusal can be tested against a symbol that really resolves.
public func sumEighteen(
    _ a: Int, _ b: Int, _ c: Int, _ d: Int, _ e: Int, _ f: Int,
    _ g: Int, _ h: Int, _ i: Int, _ j: Int, _ k: Int, _ l: Int,
    _ m: Int, _ n: Int, _ o: Int, _ p: Int, _ q: Int, _ r: Int
) -> FourWord {
    FourWord(a: a, b: b, c: q, d: r)
}

// ── class references and enums as managed wrappers ──────────

public final class Tally {
    public var value: Int
    public init(value: Int) { self.value = value }
}

public func makeTally(_ v: Int) -> Tally { Tally(value: v) }
public func readTally(_ c: Tally) -> Int { c.value }
public func bumpTally(_ c: Tally) -> Tally { Tally(value: c.value + 1) }

@frozen public enum Direction: Int {
    case north = 0, east = 1, south = 2, west = 3
}

public func makeDirection(_ raw: Int) -> Direction { Direction(rawValue: raw) ?? .north }
public func directionRaw(_ d: Direction) -> Int { d.rawValue }

// ── tuples as managed wrappers ──────────────────────────────

public func makePair(_ a: Int, _ b: Int) -> (Int, Int) { (a, b) }
public func pairSum(_ p: (Int, Int)) -> Int { p.0 + p.1 }
public func makeTriple(_ a: Int, _ b: Double, _ c: Int) -> (Int, Double, Int) { (a, b, c) }
public func tripleMiddle(_ t: (Int, Double, Int)) -> Double { t.1 }

/// A struct mixing integer and floating-point stored properties. Passed
/// directly (two words), so its fields lower into (x0, d0) — reading it as two
/// integer words puts the Double in x1.
@frozen public struct Mixed2 {
    public var n: Int
    public var d: Double
    public init(n: Int, d: Double) { self.n = n; self.d = d }
}
public func makeMixed2(_ n: Int, _ d: Double) -> Mixed2 { Mixed2(n: n, d: d) }
public func mixed2Double(_ m: Mixed2) -> Double { m.d }

/// A throwing function returning a struct that does not fit in one register,
/// and one whose result spans both banks — the two shapes a throwing call
/// could not previously return.
public func throwingFour(_ shouldThrow: Bool, _ a: Int) throws -> FourWord {
    if shouldThrow { throw MathError.outOfRange }
    return FourWord(a: a, b: a + 1, c: a + 2, d: a + 3)
}

public func throwingMixed2(_ shouldThrow: Bool, _ n: Int, _ d: Double) throws -> Mixed2 {
    if shouldThrow { throw MathError.outOfRange }
    return Mixed2(n: n, d: d)
}

/// Eight integer arguments to a throwing function — two past what the base
/// throwing thunk forwards.
public func throwingSum8(
    _ a: Int, _ b: Int, _ c: Int, _ d: Int,
    _ e: Int, _ f: Int, _ g: Int, _ h: Int
) throws -> Int {
    if a < 0 { throw MathError.outOfRange }
    return a + b + c + d + e + f + g + h
}

/// Twelve integer arguments with a register-returned struct — past the eight
/// the registers hold, so the thunk must spill, and past what the 8-wide
/// struct-return thunk forwards.
public func makeFourFrom12(
    _ a: Int, _ b: Int, _ c: Int, _ d: Int, _ e: Int, _ f: Int,
    _ g: Int, _ h: Int, _ i: Int, _ j: Int, _ k: Int, _ l: Int
) -> FourWord {
    FourWord(a: i, b: j, c: k, d: l)
}

// ── Throwing functions with wide results ────────────────────
// The error lands in x21 while the result occupies x0..x3 or the caller's x8
// buffer, so these exercise the thunks that must capture both.

@frozen public struct SixWord {
    public var a: Int, b: Int, c: Int, d: Int, e: Int, f: Int
}

public func throwingString(_ shouldThrow: Bool) throws -> String {
    if shouldThrow { throw FixtureError.boom }
    return "a throwing function's string result, long enough to be bridged"
}

public func throwingSix(_ shouldThrow: Bool, _ base: Int) throws -> SixWord {
    if shouldThrow { throw FixtureError.boom }
    return SixWord(a: base, b: base + 1, c: base + 2, d: base + 3, e: base + 4, f: base + 5)
}

// ── Nested float aggregates ───────────────────────────────────────
//
// AAPCS64 decides homogeneity RECURSIVELY. `CGFloat` is a struct wrapping one
// `Double`, so a pair of them is a struct of structs at the first level and an
// HFA of two doubles once flattened — it travels in d0/d1. A classifier that
// looks only at the immediate members sees two non-float members and lowers it
// into x0/x1, and the callee then reads whatever was in d0/d1. Nothing crashes;
// the values are simply wrong.
import CoreGraphics

@frozen public struct CGFloatPair {
    public var a: CoreGraphics.CGFloat
    public var b: CoreGraphics.CGFloat
    public init(a: CoreGraphics.CGFloat, b: CoreGraphics.CGFloat) { self.a = a; self.b = b }
}
public func makeCGFloatPair(_ a: Double, _ b: Double) -> CGFloatPair {
    CGFloatPair(a: CoreGraphics.CGFloat(a), b: CoreGraphics.CGFloat(b))
}
public func cgFloatPairSum(_ p: CGFloatPair) -> Double { Double(p.a + p.b) }

/// One level deeper: a struct of two `CGFloatPair`s is four doubles, which is
/// still an HFA — the same shape as `CGRect`, whose members are `CGPoint` and
/// `CGSize`.
@frozen public struct CGFloatQuad {
    public var lo: CGFloatPair
    public var hi: CGFloatPair
    public init(lo: CGFloatPair, hi: CGFloatPair) { self.lo = lo; self.hi = hi }
}
public func makeCGFloatQuad(_ a: Double, _ b: Double, _ c: Double, _ d: Double) -> CGFloatQuad {
    CGFloatQuad(lo: makeCGFloatPair(a, b), hi: makeCGFloatPair(c, d))
}
public func cgFloatQuadSum(_ q: CGFloatQuad) -> Double {
    Double(q.lo.a + q.lo.b + q.hi.a + q.hi.b)
}

// ── Mixed aggregates with members narrower than a word ────────────
//
// What swiftc emits for each (measured with `-emit-ir`, Swift 6.4):
//   FloatInt      { float, i64 }          the Float in s0, not d0
//   IntFloat      { i64, float }          12 bytes: the last member has no
//                                         eight readable bytes behind it
//   TwoInt32Double{ i64, double }         integers sharing a word share x0
//   FloatInt16s   { float, i32 }          ... but never merge with a Float
//   OptIntDouble  { i64, i8, double }     an Optional's tag is its own register
//   FiveFloats    indirect                five registers, though only 20 bytes
@frozen public struct FloatInt { public var f: Float; public var n: Int }
public func makeFloatInt(_ f: Double, _ n: Int) -> FloatInt { FloatInt(f: Float(f), n: n) }
public func sumFloatInt(_ v: FloatInt) -> Double { Double(v.f) + Double(v.n) }

@frozen public struct IntFloat { public var n: Int; public var f: Float }
public func makeIntFloat(_ n: Int, _ f: Double) -> IntFloat { IntFloat(n: n, f: Float(f)) }
public func sumIntFloat(_ v: IntFloat) -> Double { Double(v.f) + Double(v.n) }

@frozen public struct TwoInt32Double { public var a: Int32; public var b: Int32; public var d: Double }
public func makeTwoInt32Double(_ a: Int, _ b: Int, _ d: Double) -> TwoInt32Double {
    TwoInt32Double(a: Int32(a), b: Int32(b), d: d)
}
public func sumTwoInt32Double(_ v: TwoInt32Double) -> Double { Double(v.a) * 100 + Double(v.b) * 10 + v.d }

@frozen public struct FloatInt16s { public var f: Float; public var a: Int16; public var b: Int16 }
public func makeFloatInt16s(_ f: Double, _ a: Int, _ b: Int) -> FloatInt16s {
    FloatInt16s(f: Float(f), a: Int16(a), b: Int16(b))
}
public func sumFloatInt16s(_ v: FloatInt16s) -> Double { Double(v.a) * 100 + Double(v.b) * 10 + Double(v.f) }

@frozen public struct OptIntDouble { public var o: Int?; public var d: Double }
public func makeOptIntDouble(_ some: Bool, _ n: Int, _ d: Double) -> OptIntDouble {
    OptIntDouble(o: some ? n : nil, d: d)
}
public func sumOptIntDouble(_ v: OptIntDouble) -> Double { Double(v.o ?? -1000) + v.d }

@frozen public struct FiveFloats { public var a: Float, b: Float, c: Float, d: Float, e: Float }
public func makeFiveFloats(_ a: Double) -> FiveFloats {
    let f = Float(a); return FiveFloats(a: f, b: f + 1, c: f + 2, d: f + 3, e: f + 4)
}
public func sumFiveFloats(_ v: FiveFloats) -> Double { Double(v.a + v.b + v.c + v.d + v.e) }

public func makeFloatIntTuple(_ f: Double, _ n: Int) -> (Float, Int) { (Float(f), n) }
public func sumFloatIntTuple(_ v: (Float, Int)) -> Double { Double(v.0) + Double(v.1) }

// ── Enums whose cases carry values ───────────────────────────────

public final class Counted {
  public nonisolated(unsafe) static var live = 0
  public let n: Int
  public init(_ n: Int) { self.n = n; Counted.live += 1 }
  deinit { Counted.live -= 1 }
}
public func liveCounted() -> Int { Counted.live }

/// Swift numbers the cases that carry something first.
public enum Parcel { case nothing, note(String), pair(Int, Int), held(Counted) }
public func describe(_ parcel: Parcel) -> String {
  switch parcel {
  case .nothing: "nothing"
  case .note(let text): "note \(text)"
  case .pair(let a, let b): "pair \(a) \(b)"
  case .held(let counted): "held \(counted.n)"
  }
}

/// A case that holds its own type is in a box of its own.
public enum Tree { case leaf(Counted); indirect case fork(Tree, Tree), named(label: String) }
public func leaves(_ tree: Tree) -> [Int] {
  switch tree {
  case .leaf(let counted): [counted.n]
  case .fork(let a, let b): leaves(a) + leaves(b)
  case .named(let label): [label.count]
  }
}
public func grownTree(_ n: Int) -> Tree { .fork(.leaf(Counted(n)), .fork(.leaf(Counted(n + 1)), .named(label: "abc"))) }

public enum Several<T> { case none, one(T), many([T]) }
public func several<T>(_ values: [T]) -> Several<T> { values.isEmpty ? .none : values.count == 1 ? .one(values[0]) : .many(values) }

public enum Lost: Error, Equatable { case signal, at(Counted), after(minutes: Int)
  public static func == (a: Lost, b: Lost) -> Bool { "\(a)" == "\(b)" }
}
public func losing(_ n: Int) throws -> Int {
  if n == 0 { throw Lost.signal }
  if n < 0 { throw Lost.after(minutes: -n) }
  throw Lost.at(Counted(n))
}
public func outcome(_ n: Int) -> Result<String, any Error> { Result { n > 0 ? "\(n)" : try "\(losing(n))" } }

// ── What a closure is given to keep ──────────────────────────────

public func givingCounted(_ n: Int, _ body: (consuming Counted) -> Int) -> Int { body(Counted(n)) }
/// Used up once, and never copied.
public struct Ticket: ~Copyable {
  let n: Int
  public consuming func use() -> Int { n }
}
public enum Stub: ~Copyable { case torn, whole(Int) }
public func givingStub(_ body: (consuming Stub) -> Int) -> Int { body(.whole(3)) }
public func givingTicket(_ n: Int, _ body: (consuming Ticket) -> Int) -> Int { body(Ticket(n: n)) + 1 }
public func lendingTicket(_ n: Int, _ body: (borrowing Ticket) -> Int) -> Int { body(Ticket(n: n)) }

// ── Subscripts ───────────────────────────────────────────────────

public protocol Labelled {
  subscript(name: String) -> Counted { get set }
}
/// Counts what it is asked, and keeps the objects it is asked with.
public struct Cards: Labelled {
  var asked = 0
  var last: (Counted, Counted)?
  public init() {}
  public subscript(name: String) -> Counted {
    get { last?.1 ?? Counted(name.count) }
    set { last = (Counted(name.count), newValue) }
  }
  public subscript(near card: Counted) -> Counted {
    get { last?.1 ?? card }
    set { last = (card, newValue) }
  }
  public subscript(counting by: Int) -> Int { mutating get { asked += by; return asked } }
  public subscript(some name: String, times count: Int) -> some Collection<String> { repeatElement(name, count: count) }
}
public func labelled() -> any Labelled { Cards() }

public struct Grid {
  public let side: Int
  @usableFromInline var cells: [Int]
  @usableFromInline var held: [Int: Counted] = [:]
  public init(_ side: Int) { self.side = side; cells = Array(repeating: 0, count: side * side) }
  public subscript(row: Int, column: Int) -> Int {
    get { cells[row * side + column] }
    set { cells[row * side + column] = newValue }
  }
  public subscript(at: Int, orElse other: @autoclosure () -> Int) -> Int {
    get { cells.indices.contains(at) ? cells[at] : other() }
    set { cells[at] = newValue * other() }
  }
  public subscript<T: CustomStringConvertible>(describing value: T) -> String { "\(value) of \(side)" }
  public static subscript(kind: String) -> String { "a \(kind) grid" }
  @_alwaysEmitIntoClient public subscript(source at: Int) -> Int {
    get { cells[at] }
    set { cells[at] = newValue }
  }
  public subscript(held at: Int) -> Int {
    get { held[at]?.n ?? 0 }
    set { held[at] = Counted(newValue) }
  }
  @_alwaysEmitIntoClient public subscript(kept at: Int) -> Counted? {
    get { held[at] }
    set { held[at] = newValue }
  }
}
