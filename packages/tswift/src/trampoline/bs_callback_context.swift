//
//  bs_callback_context.swift — the context of a closure written in TypeScript.
//
//  A Swift closure is a function and a context, which Swift retains and
//  releases as it copies the closure. This is that context: an ordinary Swift
//  object, so that when the last copy of the closure goes away, its `deinit`
//  can say that the TypeScript function behind it is no longer needed. A call
//  that is still running when that happens holds a reference of its own.
//
//  `deinit` runs on whichever thread let go last. The hook it calls is a C
//  function that only puts the id in a queue (callback_release_queue.c):
//  nothing here calls JavaScript.
//

import Foundation

/// Given the id of a context that has been destroyed.
public typealias BSCallbackCleanup = @convention(c) (UInt64) -> Void

private let cleanupLock = NSLock()
private nonisolated(unsafe) var cleanupHook: BSCallbackCleanup?

private final class BSCallbackContext {
    // Native entry points read these at +16, +24 and +32, right after the
    // object's own two words. They have to come first, in this order.
    var word0: UInt64 = 0
    var word1: UInt64 = 0
    var word2: UInt64 = 0

    let id: UInt64

    init(id: UInt64) {
        self.id = id
    }

    deinit {
        cleanupLock.lock()
        let hook = cleanupHook
        cleanupLock.unlock()
        hook?(id)
    }
}

@_cdecl("bs_callback_context_set_cleanup")
public func bs_callback_context_set_cleanup(_ hook: BSCallbackCleanup?) {
    cleanupLock.lock()
    cleanupHook = hook
    cleanupLock.unlock()
}

/// Returns a +1 reference.
@_cdecl("bs_callback_context_create")
public func bs_callback_context_create(_ id: UInt64) -> UnsafeMutableRawPointer {
    Unmanaged.passRetained(BSCallbackContext(id: id)).toOpaque()
}

@_cdecl("bs_callback_context_retain")
public func bs_callback_context_retain(_ context: UnsafeMutableRawPointer) {
    _ = Unmanaged<BSCallbackContext>.fromOpaque(context).retain()
}

@_cdecl("bs_callback_context_release")
public func bs_callback_context_release(_ context: UnsafeMutableRawPointer) {
    Unmanaged<BSCallbackContext>.fromOpaque(context).release()
}

/// Whether the words are where native code reads them, which Swift does not
/// promise.
@_cdecl("bs_callback_context_layout_check")
public func bs_callback_context_layout_check() -> Bool {
    let object = BSCallbackContext(id: 0)
    (object.word0, object.word1, object.word2) = (0xA1A1_A1A1, 0xB2B2_B2B2, 0xC3C3_C3C3)
    let words = Unmanaged.passUnretained(object).toOpaque() + 16
    return withExtendedLifetime(object) {
        words.load(as: UInt64.self) == 0xA1A1_A1A1
            && words.load(fromByteOffset: 8, as: UInt64.self) == 0xB2B2_B2B2
            && words.load(fromByteOffset: 16, as: UInt64.self) == 0xC3C3_C3C3
    }
}
