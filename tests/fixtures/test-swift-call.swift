// Signatures that between them use every place Swift puts an argument or a
// result: each register class, the stack, an indirect result, self and error.

public struct Point { public var x: Double; public var y: Double }
public struct Mixed { public var n: Int; public var d: Double; public var small: Int8 }
public struct Large { public var a, b, c, d, e: Int }
public struct Failure: Error { public let code: Int }

public struct Box<T> { public var value: T }

/// Seven optionals: two words each, so most of them are on the stack, where a
/// tag takes one byte.
public func spill(
  _ a: Double?, _ b: Double?, _ c: Int32?, _ d: Double?, _ e: Bool, _ f: Int8, _ g: Double?, _ h: Int32, _ i: Int?
) -> String {
  "\(a as Any) \(b as Any) \(c as Any) \(d as Any) \(e) \(f) \(g as Any) \(h) \(i as Any)"
}

public func floats(
  _ a: Double, _ b: Float, _ p: Point, _ c: Double, _ d: Double, _ e: Double, _ f: Double, _ g: Float, _ h: Double
) -> Double { a + Double(b) * 10 + p.x * 100 + p.y * 1000 + c + d + e + f + Double(g) * 0.5 + h * 0.25 }

public func mixed(_ m: Mixed, _ l: Large) -> Mixed { Mixed(n: m.n + l.e, d: m.d * 2, small: m.small + 1) }
public func large(_ n: Int) -> Large { Large(a: n, b: n + 1, c: n + 2, d: n + 3, e: n + 4) }

public func fails(_ code: Int) throws -> Int { if code > 0 { throw Failure(code: code) }; return 7 }

extension Large {
  public func plus(_ n: Int) -> Int { a + b + c + d + e + n }
}

public func generic<T, U: Hashable>(_ t: T, _ u: U, _ n: Int8) -> Box<T> { precondition(u == u && n == 3); return Box(value: t) }

// Closures

public func callMixed(_ f: (Mixed, Double?, String) -> Mixed) -> Mixed {
  f(Mixed(n: 5, d: 1.5, small: 2), nil, "a string long enough for the heap")
}
public func callSpill(_ f: (Int, Int, Int, Int, Int, Int, Int, Int8, Int8, Double) -> Double) -> Double {
  f(1, 2, 3, 4, 5, 6, 7, 8, 9, 0.5)
}
public func callGeneric<T, R>(_ t: T, _ f: (T, Int) -> R) -> R { f(t, 9) }
public func callLarge(_ f: (Large) -> Large) -> Int { let r = f(Large(a: 1, b: 2, c: 3, d: 4, e: 5)); return r.a * 100 + r.e }

// Async, with arguments on the stack. It waits, so the stack it was called on
// is gone by the time it returns.
public func spillAsync(
  _ a: Int, _ b: Int, _ c: Int, _ d: Int, _ e: Int, _ f: Int, _ g: Int, _ h: Int, _ i: Int8, _ j: Int, _ k: Int8, _ l: String
) async throws -> String {
  try await Task.sleep(nanoseconds: 1_000)
  if k < 0 { throw Failure(code: Int(k)) }
  return "\(a) \(b) \(c) \(d) \(e) \(f) \(g) \(h) \(i) \(j) \(k) \(l)"
}
