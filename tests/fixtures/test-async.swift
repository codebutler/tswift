import Foundation

public func asyncAdd(_ a: Int, _ b: Int) async -> Int {
    try? await Task.sleep(nanoseconds: 10_000_000) // 10ms
    return a + b
}

public func asyncThrows(_ shouldThrow: Bool) async throws -> Int {
    try? await Task.sleep(nanoseconds: 5_000_000) // 5ms
    if shouldThrow { throw NSError(domain: "test", code: 1) }
    return 42
}

public func asyncIdentity(_ x: Int) async -> Int {
    return x  // no actual suspension — tests the zero-delay case
}

// ─── Non-Int return shapes (#302c) ────────────────────────────────────
//
// Probe how Swift 6.3 surfaces non-Int async returns:
//   - Double: register d0 expected (HFA-1).
//   - (Int, Int): two-word tuple — likely x0/x1 split.
//   - Larger tuple (Int, Int, Int, Int): 4 words — x0..x3 split or sret.
// All variants suspend internally so the resume path (not direct
// non-suspending return) is exercised.

public func asyncDouble(_ x: Double) async -> Double {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return x * 2.0
}

public func asyncPair(_ a: Int, _ b: Int) async -> (Int, Int) {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return (a + 1, b + 1)
}

public func asyncQuad(_ a: Int) async -> (Int, Int, Int, Int) {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return (a, a + 1, a + 2, a + 3)
}

public func asyncThrowingPair(_ shouldThrow: Bool) async throws -> (Int, Int) {
    try? await Task.sleep(nanoseconds: 1_000_000)
    if shouldThrow { throw NSError(domain: "test", code: 7) }
    return (123, 456)
}

// ─── #302e: Final async ABI gaps ──────────────────────────────────────
//
// Three gaps in the async dispatch path are closed here:
//   1. Float / HFA arg passing: `asyncDoubleAdd` takes 2 Doubles, must
//      arrive in d0/d1.
//   2. >2 args: `asyncFiveInts` and `asyncEightMixed` exercise the
//      8-int / 8-double entry-shim path.
//   3. Mixed int + float args: `asyncMixedIntDouble`.
//
// Suspension is forced with Task.sleep so the resume path is the one
// that has to recover the result (not a non-suspending direct return).

public func asyncDoubleAdd(_ x: Double, _ y: Double) async -> Double {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return x + y
}

public func asyncFiveInts(_ a: Int, _ b: Int, _ c: Int, _ d: Int, _ e: Int) async -> Int {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return a + b + c + d + e
}

public func asyncMixedIntDouble(_ i: Int, _ d: Double) async -> Double {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return Double(i) + d
}

public func asyncEightDoubles(_ a: Double, _ b: Double, _ c: Double, _ d: Double,
                              _ e: Double, _ f: Double, _ g: Double, _ h: Double)
    async -> Double {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return a + b + c + d + e + f + g + h
}

// ─── @MainActor async (#302d) ─────────────────────────────────────────
//
// MainActor-isolated async function. Calling this from a generic / global
// concurrent executor without a `swift_task_switch` hop crashes (Swift 6.3
// runtime asserts that the task is running on the main actor before
// entering the body). The bridge MUST kick the task off on the main
// executor — exercised by `mainActorAsyncReturnInt` returning `pthread_main_np()`.

import Darwin

@MainActor
public func mainActorAsyncReturnInt() async -> Int {
    // Force a real suspension so we go through the full resume/executor path.
    try? await Task.sleep(nanoseconds: 1_000_000)
    // Return 1 if executing on the main thread, 0 otherwise. Read from the
    // C-ABI `pthread_main_np()` so the result is observable from TS.
    return Int(pthread_main_np())
}

@MainActor
public func mainActorAsyncAdd(_ a: Int, _ b: Int) async -> Int {
    try? await Task.sleep(nanoseconds: 1_000_000)
    precondition(pthread_main_np() != 0, "expected main thread for @MainActor body")
    return a + b
}

// ── async indirect-result fixtures ───────────────────────────────────
//
// The async bridge captures x0..x3 and d0..d3 at the resume site, which covers
// results up to four registers. Past that Swift returns indirectly, and the
// resume contract changes. These bracket that boundary so the change can be
// measured rather than guessed.

public func asyncFiveInts(_ base: Int) async -> (Int, Int, Int, Int, Int) {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return (base, base + 1, base + 2, base + 3, base + 4)
}

public func asyncFourInts(_ base: Int) async -> (Int, Int, Int, Int) {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return (base, base + 1, base + 2, base + 3)
}

/// A large struct — well past any register-return threshold.
@frozen public struct AsyncBig {
    public var a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int
}
public func asyncBigStruct(_ base: Int) async -> AsyncBig {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return AsyncBig(a: base, b: base + 1, c: base + 2, d: base + 3,
                    e: base + 4, f: base + 5, g: base + 6, h: base + 7)
}

/// stack-spilled async inputs: past the eight integer argument registers,
/// so the remainder must reach the callee on the stack.
public func asyncTenInts(
    _ a: Int, _ b: Int, _ c: Int, _ d: Int, _ e: Int,
    _ f: Int, _ g: Int, _ h: Int, _ i: Int, _ j: Int
) async -> Int {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return a * 1 + b * 10 + c * 100 + d * 1_000 + e * 10_000
        + f * 100_000 + g * 1_000_000 + h * 10_000_000
        + i * 100_000_000 + j * 1_000_000_000
}

/// A Swift-side caller of an indirect-result async function. Disassembling
/// this shows how the compiler actually sets up the result buffer, which is
/// the thing the bridge has to reproduce.
public func callAsyncFiveInts() async -> Int {
    let t = await asyncFiveInts(1)
    return t.0 + t.4
}

// ─── Async results that do not fit the captured register set ────
// The resume thunks capture x0..x3 and d0..d3; a String carries refcounted
// storage and a six-word struct returns through the task's indirect buffer.

@frozen public struct AsyncSix {
    public var a: Int, b: Int, c: Int, d: Int, e: Int, f: Int
}

public func asyncString(_ n: Int) async -> String {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return "an async string result long enough to be bridged: \(n)"
}

public func asyncSix(_ base: Int) async -> AsyncSix {
    try? await Task.sleep(nanoseconds: 1_000_000)
    return AsyncSix(a: base, b: base + 1, c: base + 2, d: base + 3, e: base + 4, f: base + 5)
}

// ─── Properties that are async, or throw ──────────────────────────────
// Neither is in the name of a getter's symbol.

public struct Station {
    public let name: String
    public init(name: String) { self.name = name }

    public static var nearest: Station {
        get async {
            try? await Task.sleep(nanoseconds: 1_000_000)
            return Station(name: "Nearest")
        }
    }

    public static var open: Bool {
        get async throws {
            try? await Task.sleep(nanoseconds: 1_000_000)
            throw NSError(domain: "closed", code: 3)
        }
    }

    public var platforms: Int {
        get throws {
            if name.isEmpty { throw NSError(domain: "unnamed", code: 4) }
            return name.count
        }
    }

    public subscript(platform: Int) -> String {
        get async throws {
            try? await Task.sleep(nanoseconds: 1_000_000)
            if platform > 9 { throw NSError(domain: "no platform", code: platform) }
            return "\(name) \(platform)"
        }
    }
}
