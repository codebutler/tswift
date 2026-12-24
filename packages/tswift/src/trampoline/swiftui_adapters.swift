//
//  swiftui_adapters.swift — the Swift types SwiftUI calls back into.
//
//  SwiftUI decides when a view's `body` runs, which properties it depends on
//  and how long its state lives. It learns those things from Swift types, so
//  TypeScript needs real Swift types to stand behind. These are generic
//  stand-ins: each holds an id, and asks TypeScript for everything else.
//
//  What belongs here: types SwiftUI must be able to CALL (a View, observable
//  storage). What does not: anything TypeScript can call directly, any
//  particular view, and any wrapper for a framework API.
//
//  Threads: TypeScript runs on one thread. `invoke` is `xthread_invoke` from
//  cross_thread.c, which gets there from any other.
//
import AppKit
import Observation
import SwiftUI

public typealias BSInvoke = @convention(c) (UInt64, UInt64, UnsafePointer<UInt64>?, UInt32) -> Void
public typealias BSReleased = @convention(c) (UInt64) -> Void

private nonisolated(unsafe) var invoke: BSInvoke?
private nonisolated(unsafe) var bodyCallback: UInt64 = 0
private nonisolated(unsafe) var equalCallback: UInt64 = 0
private nonisolated(unsafe) var valueCallback: UInt64 = 0
private nonisolated(unsafe) var preferenceCallback: UInt64 = 0
private nonisolated(unsafe) var released: BSReleased?

@_cdecl("bs_ui_install")
public func bs_ui_install(_ invokeFn: BSInvoke, _ body: UInt64, _ equal: UInt64, _ value: UInt64, _ preference: UInt64, _ releasedFn: BSReleased) {
    invoke = invokeFn
    bodyCallback = body
    equalCallback = equal
    valueCallback = value
    preferenceCallback = preference
    released = releasedFn
}

/// Names one TypeScript object, and says when Swift has finished with it.
private final class BSHandle: Sendable {
    let id: UInt64
    init(id: UInt64) { self.id = id }

    /// Whether two views or modifiers say the same thing. SwiftUI asks before
    /// it runs the body of one that was made again.
    func describesSame(as other: BSHandle) -> Bool {
        if self === other { return true }
        var result = false
        withExtendedLifetime((self, other)) {
            withUnsafeMutablePointer(to: &result) {
                invoke?(equalCallback, 0, [id, other.id, UInt64(UInt(bitPattern: $0)), 0, 0, 0, 0, 0], 0)
            }
        }
        return result
    }
    deinit { released?(id) }
}

/// Observable storage whose values live in TypeScript.
///
/// Properties are identified by number. SwiftUI only needs to know that one was
/// read or is about to change, so a value can be anything TypeScript can hold.
private final class BSStore: Observable, @unchecked Sendable {
    /// 0 until TypeScript adopts the store.
    var id: UInt64 = 0
    /// The versions of a view's state, for a store that holds one.
    var versions: Binding<BSVersions>?
    private let registrar = ObservationRegistrar()

    subscript(key: UInt64) -> Bool { false }

    func access(_ key: UInt64) { registrar.access(self, keyPath: \BSStore.[key]) }
    func willSet(_ key: UInt64) { registrar.willSet(self, keyPath: \BSStore.[key]) }
    func didSet(_ key: UInt64) {
        registrar.didSet(self, keyPath: \BSStore.[key])
        versions?.wrappedValue.changed(key)
    }
    deinit { if id != 0 { released?(id) } }
}

/// How often each value of a view's state has changed.
///
/// A body depends on the values it reads, through the store. A binding it hands
/// on must not make it depend on the value, only whatever uses the binding, and
/// that SwiftUI arranges for bindings projected from a `@State`: this one.
private struct BSVersions {
    private var counts: [UInt64: UInt64] = [:]
    mutating func changed(_ key: UInt64) { counts[key, default: 0] &+= 1 }

    /// The value itself, by way of TypeScript. Setting it there counts the
    /// change in what SwiftUI holds; this copy, which replaces that, counts it too.
    subscript<Value>(key: UInt64, target: BSTarget<Value>) -> Value {
        get { target.value }
        set {
            target.value = newValue
            changed(key)
        }
    }
}

/// Reads and writes one value in TypeScript. Part of a key path, so Hashable.
private final class BSTarget<Value>: Hashable {
    private let handle: BSHandle
    /// What it was when TypeScript last had one of this type.
    private var last: Value

    init(_ handle: BSHandle, _ first: Value) {
        self.handle = handle
        last = first
    }

    var value: Value {
        get {
            let place = UnsafeMutablePointer<Value>.allocate(capacity: 1)
            defer { place.deallocate() }
            if exchange(place, write: false) { last = place.move() }
            return last
        }
        set { withUnsafePointer(to: newValue) { _ = exchange($0, write: true) } }
    }

    private func exchange(_ place: UnsafeRawPointer, write: Bool) -> Bool {
        var done = false
        withUnsafeMutablePointer(to: &done) {
            invoke?(valueCallback, 0, [
                handle.id, UInt64(UInt(bitPattern: place)), write ? 1 : 0, UInt64(UInt(bitPattern: $0)), 0, 0, 0, 0,
            ], 0)
        }
        return done
    }

    static func == (a: BSTarget, b: BSTarget) -> Bool { a === b }
    func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }
}

/// By identity, so that a model in the environment changes only when another
/// one takes its place.
extension BSStore: Equatable {
    static func == (a: BSStore, b: BSStore) -> Bool { a === b }
}

private struct BSObjectsKey: EnvironmentKey {
    static let defaultValue: [UInt64: BSStore] = [:]
}

extension EnvironmentValues {
    /// Models put in the environment by TypeScript, by class.
    fileprivate var bsObjects: [UInt64: BSStore] {
        get { self[BSObjectsKey.self] }
        set { self[BSObjectsKey.self] = newValue }
    }
}

/// One run of a `body`: what TypeScript read, and what it returned.
private final class BSFrame {
    let objects: [UInt64: BSStore]
    var accesses: [(BSStore, UInt64)] = []
    var result: AnyView?
    init(objects: [UInt64: BSStore]) { self.objects = objects }
}

private func evaluate(
    _ view: BSHandle, _ state: BSStore, _ environment: some BSEnvironment,
    content: UnsafeRawPointer? = nil, contentType: Any.Type? = nil
) -> AnyView {
    let frame = BSFrame(objects: environment.objects)
    withExtendedLifetime((view, state, frame)) {
        environment.withValues { values in
            let arguments: [UInt64] = [
                view.id,
                UInt64(UInt(bitPattern: Unmanaged.passUnretained(state).toOpaque())),
                UInt64(UInt(bitPattern: Unmanaged.passUnretained(frame).toOpaque())),
                UInt64(UInt(bitPattern: values)),
                UInt64(UInt(bitPattern: content)),
                contentType.map { UInt64(UInt(bitPattern: unsafeBitCast($0, to: UnsafeRawPointer.self))) } ?? 0,
                0, 0,
            ]
            invoke?(bodyCallback, 0, arguments, 0)
        }
        // Observation records reads per thread, and TypeScript may have run on
        // another one, so the reads are replayed here.
        for (store, key) in frame.accesses { store.access(key) }
    }
    return frame.result ?? AnyView(EmptyView())
}

/// What a body may read from SwiftUI's environment. Reading all of it is a
/// separate type because that re-runs `body` whenever any of it changes.
private protocol BSEnvironment: DynamicProperty {
    init()
    var objects: [UInt64: BSStore] { get }
    func withValues(_ body: (UnsafePointer<EnvironmentValues>?) -> Void)
}

private struct BSObjects: BSEnvironment {
    @Environment(\.bsObjects) var objects
    func withValues(_ body: (UnsafePointer<EnvironmentValues>?) -> Void) { body(nil) }
}

private struct BSAllValues: BSEnvironment {
    @Environment(\.self) private var values
    var objects: [UInt64: BSStore] { values.bsObjects }
    func withValues(_ body: (UnsafePointer<EnvironmentValues>?) -> Void) { withUnsafePointer(to: values, body) }
}

private struct BSView<Reads: BSEnvironment>: View, Equatable {
    let view: BSHandle
    @State private var state = BSStore()
    @State private var versions = BSVersions()
    private var environment = Reads()

    init(view: BSHandle) { self.view = view }

    nonisolated static func == (a: Self, b: Self) -> Bool { a.view.describesSame(as: b.view) }

    var body: AnyView {
        state.versions = $versions
        return evaluate(view, state, environment)
    }
}

private struct BSModifier<Reads: BSEnvironment>: ViewModifier, Equatable {
    let view: BSHandle
    @State private var state = BSStore()
    @State private var versions = BSVersions()
    private var environment = Reads()

    init(view: BSHandle) { self.view = view }

    nonisolated static func == (a: Self, b: Self) -> Bool { a.view.describesSame(as: b.view) }

    func body(content: Content) -> AnyView {
        state.versions = $versions
        return withUnsafePointer(to: content) {
            evaluate(view, state, environment, content: UnsafeRawPointer($0), contentType: Content.self)
        }
    }
}

private func adapter(_ isModifier: Bool, _ readsEnvironment: Bool) -> Any.Type {
    switch (isModifier, readsEnvironment) {
    case (false, false): BSView<BSObjects>.self
    case (false, true): BSView<BSAllValues>.self
    case (true, false): BSModifier<BSObjects>.self
    case (true, true): BSModifier<BSAllValues>.self
    }
}

@_cdecl("bs_ui_view_type")
public func bs_ui_view_type(_ isModifier: Bool, _ readsEnvironment: Bool) -> UnsafeRawPointer {
    unsafeBitCast(adapter(isModifier, readsEnvironment), to: UnsafeRawPointer.self)
}

@_cdecl("bs_ui_view_init")
public func bs_ui_view_init(_ out: UnsafeMutableRawPointer, _ id: UInt64, _ isModifier: Bool, _ readsEnvironment: Bool) {
    let handle = BSHandle(id: id)
    switch (isModifier, readsEnvironment) {
    case (false, false): out.initializeMemory(as: BSView<BSObjects>.self, to: .init(view: handle))
    case (false, true): out.initializeMemory(as: BSView<BSAllValues>.self, to: .init(view: handle))
    case (true, false): out.initializeMemory(as: BSModifier<BSObjects>.self, to: .init(view: handle))
    case (true, true): out.initializeMemory(as: BSModifier<BSAllValues>.self, to: .init(view: handle))
    }
}

// MARK: - Values

/// The nth type made from this names the nth TypeScript class, so that SwiftUI
/// can tell values of different classes apart as it does Swift types.
private enum BSNext<Previous> {}

private func nthType(_ index: UInt64) -> Any.Type {
    func next<T>(_: T.Type) -> Any.Type { BSNext<T>.self }
    var type: Any.Type = Never.self
    for _ in 0..<index { type = _openExistential(type, do: next) }
    return type
}

/// A TypeScript object where SwiftUI needs a Swift value: something to
/// navigate to, a tag, a selection. Equal objects have equal keys.
private struct BSValue<Class>: Hashable, Identifiable {
    let object: BSHandle
    let key: UInt64
    var id: UInt64 { key }
    static func == (a: Self, b: Self) -> Bool { a.key == b.key }
    func hash(into hasher: inout Hasher) { hasher.combine(key) }
}

/// A TypeScript object in a list, identified by a value of any Swift type.
private struct BSElement<ID: Hashable>: Identifiable {
    let object: BSHandle
    let id: ID
}

@_cdecl("bs_ui_value_type")
public func bs_ui_value_type(_ index: UInt64) -> UnsafeRawPointer {
    func value<T>(_: T.Type) -> Any.Type { BSValue<T>.self }
    return unsafeBitCast(_openExistential(nthType(index), do: value), to: UnsafeRawPointer.self)
}

/// The class does not affect the layout, so this serves every one.
@_cdecl("bs_ui_value_init")
public func bs_ui_value_init(_ out: UnsafeMutableRawPointer, _ id: UInt64, _ key: UInt64) {
    out.initializeMemory(as: BSValue<Never>.self, to: BSValue(object: BSHandle(id: id), key: key))
}

/// The type of a list's elements with this type of id. Null if not Hashable.
@_cdecl("bs_ui_element_type")
public func bs_ui_element_type(_ idType: UnsafeRawPointer) -> UnsafeRawPointer? {
    func element<ID: Hashable>(_: ID.Type) -> Any.Type { BSElement<ID>.self }
    guard let id = unsafeBitCast(idType, to: Any.Type.self) as? any Hashable.Type else { return nil }
    return unsafeBitCast(element(id), to: UnsafeRawPointer.self)
}

@_cdecl("bs_ui_element_init")
public func bs_ui_element_init(
    _ out: UnsafeMutableRawPointer, _ object: UInt64, _ id: UnsafeRawPointer, _ idType: UnsafeRawPointer
) {
    func initialize<ID: Hashable>(_: ID.Type) {
        out.initializeMemory(
            as: BSElement<ID>.self,
            to: BSElement(object: BSHandle(id: object), id: id.assumingMemoryBound(to: ID.self).pointee))
    }
    if let type = unsafeBitCast(idType, to: Any.Type.self) as? any Hashable.Type { initialize(type) }
}

/// The TypeScript object a BSValue or BSElement stands for: both start with it.
@_cdecl("bs_ui_object_id")
public func bs_ui_object_id(_ value: UnsafeRawPointer) -> UInt64 {
    value.assumingMemoryBound(to: BSHandle.self).pointee.id
}

// MARK: - Preferences

/// A preference key written in TypeScript, which knows it by this type.
private struct BSPreference<Key, Value>: PreferenceKey {
    static var defaultValue: Value {
        guard let value = ask(nil, nil) else { fatalError("TypeScript has no default for a preference") }
        return value
    }

    static func reduce(value: inout Value, nextValue: () -> Value) {
        let next = nextValue()
        let reduced = withUnsafePointer(to: value) { value in withUnsafePointer(to: next) { ask(value, $0) } }
        if let reduced { value = reduced }
    }

    /// The default, or what two values make together. Nil if TypeScript threw.
    private static func ask(_ value: UnsafePointer<Value>?, _ next: UnsafePointer<Value>?) -> Value? {
        let place = UnsafeMutablePointer<Value>.allocate(capacity: 1)
        defer { place.deallocate() }
        var done = false
        withUnsafeMutablePointer(to: &done) {
            invoke?(preferenceCallback, 0, [
                UInt64(UInt(bitPattern: unsafeBitCast(Self.self as Any.Type, to: UnsafeRawPointer.self))),
                UInt64(UInt(bitPattern: value)), UInt64(UInt(bitPattern: next)), UInt64(UInt(bitPattern: place)),
                UInt64(UInt(bitPattern: $0)), 0, 0, 0,
            ], 0)
        }
        return done ? place.move() : nil
    }
}

/// The nth preference key, with values of this type.
@_cdecl("bs_ui_preference_type")
public func bs_ui_preference_type(_ index: UInt64, _ valueType: UnsafeRawPointer) -> UnsafeRawPointer {
    func withKey<Key>(_: Key.Type) -> Any.Type {
        func withValue<Value>(_: Value.Type) -> Any.Type { BSPreference<Key, Value>.self }
        return _openExistential(unsafeBitCast(valueType, to: Any.Type.self), do: withValue)
    }
    return unsafeBitCast(_openExistential(nthType(index), do: withKey), to: UnsafeRawPointer.self)
}

private func erase(_ value: UnsafeRawPointer, _ type: UnsafeRawPointer) -> AnyView? {
    func open<V: View>(_: V.Type) -> AnyView { AnyView(value.assumingMemoryBound(to: V.self).pointee) }
    guard let view = unsafeBitCast(type, to: Any.Type.self) as? any View.Type else { return nil }
    return open(view)
}

/// Copy a view of any type into the frame. False if the type is not a View.
@_cdecl("bs_ui_frame_return")
public func bs_ui_frame_return(
    _ frame: UnsafeRawPointer, _ value: UnsafeRawPointer, _ type: UnsafeRawPointer
) -> Bool {
    guard let view = erase(value, type) else { return false }
    Unmanaged<BSFrame>.fromOpaque(frame).takeUnretainedValue().result = view
    return true
}

/// The TypeScript id of the model of this class in the environment, or 0.
@_cdecl("bs_ui_frame_object")
public func bs_ui_frame_object(_ frame: UnsafeRawPointer, _ classId: UInt64) -> UInt64 {
    Unmanaged<BSFrame>.fromOpaque(frame).takeUnretainedValue().objects[classId]?.id ?? 0
}

/// `view` with a model added to its environment, as an AnyView written to `out`.
@_cdecl("bs_ui_environment_object")
public func bs_ui_environment_object(
    _ out: UnsafeMutableRawPointer, _ value: UnsafeRawPointer, _ type: UnsafeRawPointer,
    _ classId: UInt64, _ store: UnsafeRawPointer
) -> Bool {
    guard let view = erase(value, type) else { return false }
    let model = Unmanaged<BSStore>.fromOpaque(store).takeUnretainedValue()
    out.initializeMemory(
        as: AnyView.self,
        to: AnyView(view.transformEnvironment(\.bsObjects) { $0[classId] = model }))
    return true
}

@_cdecl("bs_ui_store_create")
public func bs_ui_store_create(_ id: UInt64) -> UnsafeMutableRawPointer {
    let store = BSStore()
    store.id = id
    return Unmanaged.passRetained(store).toOpaque()
}

@_cdecl("bs_ui_store_release")
public func bs_ui_store_release(_ store: UnsafeMutableRawPointer) {
    Unmanaged<BSStore>.fromOpaque(store).release()
}

@_cdecl("bs_ui_store_id")
public func bs_ui_store_id(_ store: UnsafeRawPointer) -> UInt64 {
    Unmanaged<BSStore>.fromOpaque(store).takeUnretainedValue().id
}

@_cdecl("bs_ui_store_adopt")
public func bs_ui_store_adopt(_ store: UnsafeRawPointer, _ id: UInt64) {
    Unmanaged<BSStore>.fromOpaque(store).takeUnretainedValue().id = id
}

/// Record a read, in the running body's frame if there is one.
@_cdecl("bs_ui_store_access")
public func bs_ui_store_access(_ store: UnsafeRawPointer, _ key: UInt64, _ frame: UnsafeRawPointer?) {
    let store = Unmanaged<BSStore>.fromOpaque(store).takeUnretainedValue()
    if let frame {
        Unmanaged<BSFrame>.fromOpaque(frame).takeUnretainedValue().accesses.append((store, key))
    } else {
        store.access(key)
    }
}

@_cdecl("bs_ui_store_will_set")
public func bs_ui_store_will_set(_ store: UnsafeRawPointer, _ key: UInt64) {
    Unmanaged<BSStore>.fromOpaque(store).takeUnretainedValue().willSet(key)
}

/// `$value` for one value of a view's state: a binding SwiftUI knows the changes
/// of, to the value TypeScript calls `id`. `first` is what it is now. Written to
/// `out`, a `Binding<type>`.
@_cdecl("bs_ui_state_binding")
public func bs_ui_state_binding(
    _ store: UnsafeRawPointer, _ key: UInt64, _ id: UInt64, _ first: UnsafeRawPointer, _ type: UnsafeRawPointer, _ out: UnsafeMutableRawPointer
) -> Bool {
    guard let versions = Unmanaged<BSStore>.fromOpaque(store).takeUnretainedValue().versions else { return false }
    func project<Value>(_: Value.Type) {
        let target = BSTarget(BSHandle(id: id), first.assumingMemoryBound(to: Value.self).pointee)
        out.initializeMemory(as: Binding<Value>.self, to: versions[key, target])
    }
    _openExistential(unsafeBitCast(type, to: Any.Type.self), do: project)
    return true
}

@_cdecl("bs_ui_store_did_set")
public func bs_ui_store_did_set(_ store: UnsafeRawPointer, _ key: UInt64) {
    Unmanaged<BSStore>.fromOpaque(store).takeUnretainedValue().didSet(key)
}

// MARK: - Scenes

/// Windows TypeScript has asked for and SwiftUI has not opened yet.
private final class BSWindowRequests: Observable, @unchecked Sendable {
    private let registrar = ObservationRegistrar()
    private var ids: [String] = []
    private var count = 0

    /// Goes up with every request.
    var total: Int {
        registrar.access(self, keyPath: \.total)
        return count
    }

    func add(_ id: String) {
        registrar.withMutation(of: self, keyPath: \.total) {
            ids.append(id)
            count += 1
        }
    }

    func take() -> [String] {
        defer { ids = [] }
        return ids
    }
}

/// A scene, and the opening of its windows from within SwiftUI's updates.
///
/// It matters where from. SwiftUI holds back what follows from an update until
/// the update is over, so a window opened during one is on screen before its
/// content can take the focus, as a Swift app's first window is. Opened from
/// anywhere else, its first button would start with the focus instead.
private struct BSScene<Content: Scene>: Scene {
    let content: Content
    let requests: BSWindowRequests
    @Environment(\.openWindow) private var openWindow

    init(_ content: Content, _ requests: BSWindowRequests) {
        self.content = content
        self.requests = requests
    }

    var body: some Scene {
        // Initially too: the first request can come before the first evaluation.
        content.onChange(of: requests.total, initial: true) { for id in requests.take() { openWindow(id: id) } }
    }
}

/// Install a scene of any type in NSApplication. Returns what opens its windows,
/// or null if the type is not a Scene. Both last as long as the app does.
@_cdecl("bs_ui_scene_install")
@MainActor public func bs_ui_scene_install(_ value: UnsafeRawPointer, _ type: UnsafeRawPointer) -> UnsafeMutableRawPointer? {
    guard #available(macOS 26.0, *), let scene = unsafeBitCast(type, to: Any.Type.self) as? any Scene.Type else { return nil }
    let requests = BSWindowRequests()
    func install<S: Scene>(_: S.Type) {
        let content = value.assumingMemoryBound(to: S.self).pointee
        NSApplication.shared.addSceneRepresentation(NSHostingSceneRepresentation { BSScene(content, requests) })
    }
    install(scene)
    return Unmanaged.passRetained(requests).toOpaque()
}

/// Open the window scene with this id, in SwiftUI's next update.
@_cdecl("bs_ui_scene_open_window")
@MainActor public func bs_ui_scene_open_window(_ requests: UnsafeRawPointer, _ id: UnsafePointer<CChar>) {
    Unmanaged<BSWindowRequests>.fromOpaque(requests).takeUnretainedValue().add(String(cString: id))
}
