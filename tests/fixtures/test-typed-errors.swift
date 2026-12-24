// Functions that say which error they throw, `throws(E)`. How the error travels
// depends on it, and on what the function returns.

/// In registers: `@frozen`, and whole numbers only.
@frozen public enum Small: Error, Equatable { case a, b }
@frozen public struct Pair: Error { public let code: Int; public let detail: Int }
/// By address: a float, too many words, and one that may change.
@frozen public struct Real: Error { public let value: Double }
@frozen public struct Large: Error { public let a, b, c, d, e: Int }
public struct Hidden: Error { public let code: Int }

public func small(_ x: Int) throws(Small) -> Int { if x < 0 { throw .b }; return x }
public func pair(_ x: Int) throws(Pair) -> (Double, Int) { if x < 0 { throw Pair(code: 3, detail: x) }; return (Double(x) / 2, x) }
public func pairOnly(_ x: Int) throws(Pair) { if x < 0 { throw Pair(code: 3, detail: x) } }
public func pairOrMany(_ x: Int) throws(Pair) -> (Int, Int, Int, Int, Int) { if x < 0 { throw Pair(code: 3, detail: x) }; return (x, 1, 2, 3, 4) }
public func pairOrAny<T>(_ value: T, _ x: Int) throws(Pair) -> T { if x < 0 { throw Pair(code: 3, detail: x) }; return value }
public func real(_ x: Int) throws(Real) -> Int { if x < 0 { throw Real(value: 1.5) }; return x }
public func large(_ x: Int) throws(Large) -> Int { if x < 0 { throw Large(a: 1, b: 2, c: 3, d: 4, e: x) }; return x }
public func hidden(_ x: Int) throws(Hidden) -> Int { if x < 0 { throw Hidden(code: x) }; return x }
public func given<E: Error>(_ error: E, _ x: Int) throws(E) -> Int { if x < 0 { throw error }; return x }

public func laterPair(_ x: Int) async throws(Pair) -> Int { await Task.yield(); if x < 0 { throw Pair(code: 3, detail: x) }; return x }
public func laterHidden(_ x: Int) async throws(Hidden) -> String { await Task.yield(); if x < 0 { throw Hidden(code: x) }; return "\(x)" }
public func laterGiven<E: Error, T>(_ error: E, _ value: T, _ x: Int) async throws(E) -> T { await Task.yield(); if x < 0 { throw error }; return value }

/// Closures. What they throw is told, so that a test sees what arrives.
public func tried<E: Error>(_ body: (Int) throws(E) -> Int) throws(E) -> Int { try body(20) + 1 }
public func triedLater<E: Error>(_ body: (Int) async throws(E) -> Int) async throws(E) -> Int { try await body(20) + 1 }
public func toldPair(_ body: () throws(Pair) -> Int) -> String { do { return "\(try body())" } catch { return "\(error.code) \(error.detail)" } }
public func toldPairOrMany(_ body: (Int) throws(Pair) -> String) -> String { do { return try body(5) } catch { return "\(error.code) \(error.detail)" } }
public func toldHidden(_ body: (Int) throws(Hidden) -> Int) -> String { do { return "\(try body(5))" } catch { return "hidden \(error.code)" } }
public func toldPairLater(_ body: (Int) async throws(Pair) -> Int) async -> String { do { return "\(try await body(5))" } catch { return "\(error.code) \(error.detail)" } }
public func toldHiddenLater(_ body: (Int) async throws(Hidden) -> Int) async -> String { do { return "\(try await body(5))" } catch { return "hidden \(error.code)" } }

/// A requirement's error goes before the type and its conformance.
public protocol Source {
  associatedtype Failure: Error
  func take(_ x: Int) throws(Failure) -> Int
  func takeLater<T>(_ x: T, _ fail: Bool) async throws(Failure) -> T
}
struct PairSource: Source {
  func take(_ x: Int) throws(Pair) -> Int { try small(x: x) }
  private func small(x: Int) throws(Pair) -> Int { if x < 0 { throw Pair(code: 9, detail: x) }; return x * 2 }
  func takeLater<T>(_ x: T, _ fail: Bool) async throws(Pair) -> T { await Task.yield(); if fail { throw Pair(code: 9, detail: 1) }; return x }
}
public func anySource() -> any Source { PairSource() }
