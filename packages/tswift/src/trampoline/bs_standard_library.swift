//
//  bs_standard_library.swift — what only Swift can make of its own library.
//
//  `String` and `Array` have representations that are the standard library's
//  own business, and it exports no function with a C signature to make or read
//  one. These do, by the public API, and nothing here is about any framework.
//

/// The size of a `String`, for whoever makes room for one.
@_cdecl("bs_string_size")
public func bs_string_size() -> Int {
    MemoryLayout<String>.size
}

/// Makes a `String` of UTF-8 at `destination`, whose owner it belongs to.
/// By count, so it may contain zeros; `bytes` may be null for none.
@_cdecl("bs_string_init")
public func bs_string_init(_ destination: UnsafeMutableRawPointer, _ bytes: UnsafePointer<UInt8>?, _ count: Int) {
    let utf8 = UnsafeBufferPointer(start: bytes, count: count)
    destination.initializeMemory(as: String.self, to: String(decoding: utf8, as: UTF8.self))
}

@_cdecl("bs_string_utf8_count")
public func bs_string_utf8_count(_ string: UnsafeRawPointer) -> Int {
    string.assumingMemoryBound(to: String.self).pointee.utf8.count
}

/// Writes the UTF-8 of a `String` to `destination`, which has room for all of it.
@_cdecl("bs_string_copy_utf8")
public func bs_string_copy_utf8(_ string: UnsafeRawPointer, _ destination: UnsafeMutablePointer<UInt8>) {
    let utf8 = string.assumingMemoryBound(to: String.self).pointee.utf8
    _ = UnsafeMutableBufferPointer(start: destination, count: utf8.count).initialize(from: utf8)
}

/// Moves `count` values of type `element` from `source` into a new `Array` at
/// `destination`, whose owner it belongs to.
@_cdecl("bs_array_init")
public func bs_array_init(_ destination: UnsafeMutableRawPointer, _ element: UInt, _ source: UnsafeMutableRawPointer, _ count: Int) {
    func create<T>(_: T.Type) {
        let array = [T](unsafeUninitializedCapacity: count) { elements, initialized in
            elements.baseAddress?.moveInitialize(from: source.assumingMemoryBound(to: T.self), count: count)
            initialized = count
        }
        destination.initializeMemory(as: [T].self, to: array)
    }
    _openExistential(unsafeBitCast(element, to: Any.Type.self), do: create)
}
