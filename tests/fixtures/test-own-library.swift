// A library someone else wrote, as a program in TypeScript would use it.
import Foundation
import Observation
import SwiftUI

public struct Recipe: Hashable, Identifiable, Sendable {
  public let id: Int
  public var title: String
  public var servings: Int
  public init(id: Int, title: String, servings: Int = Recipe.usualServings()) {
    self.id = id
    self.title = title
    self.servings = servings
  }
  public static func usualServings() -> Int { 4 }
  public func scaled(by factor: Double) -> Recipe { Recipe(id: id, title: title, servings: Int(Double(servings) * factor)) }
}

public enum Course: Equatable { case starter, main(Recipe), dessert(sweetness: Int) }

@Observable public final class Cookbook {
  public var recipes: [Recipe]
  public init(recipes: [Recipe] = []) { self.recipes = recipes }
  public func add(_ recipe: Recipe) { recipes.append(recipe) }
}

public enum KitchenError: Error { case empty }
extension Cookbook {
  public func first() throws -> Recipe {
    guard let recipe = recipes.first else { throw KitchenError.empty }
    return recipe
  }
  public func load(_ title: String) async -> Recipe {
    try? await Task.sleep(nanoseconds: 1_000)
    return Recipe(id: 7, title: title)
  }
}

/// A view, which TypeScript puts among Apple's.
public struct RecipeRow<Accessory: View>: View {
  let recipe: Recipe
  let accessory: Accessory
  public init(_ recipe: Recipe, @ViewBuilder accessory: () -> Accessory) {
    self.recipe = recipe
    self.accessory = accessory()
  }
  public var body: some View {
    HStack { Text(recipe.title); Spacer(); accessory }.frame(width: 300, height: CGFloat(recipe.servings) * 10)
  }
}

/// On other modules' types and protocols.
extension Recipe { @_alwaysEmitIntoClient public var isForMany: Bool { servings > 4 } }
extension String { public func shouted() -> String { uppercased() + "!" } }
extension View { public func boxed(_ side: CGFloat) -> some View { frame(width: side, height: side) } }
extension Color { public static var kitchen: Color { Color(red: 1, green: 0.5, blue: 0) } }

/// A collection, whose slices a closure is given, as none of Apple's is.
public struct Shelf: Collection {
  let recipes: [Recipe]
  public init(_ recipes: [Recipe]) { self.recipes = recipes }
  public var startIndex: Int { 0 }
  public var endIndex: Int { recipes.count }
  public func index(after i: Int) -> Int { i + 1 }
  public subscript(position: Int) -> Recipe { recipes[position] }
  public subscript(bounds: Range<Int>) -> Shelf { Shelf(Array(recipes[bounds])) }
}
public func halves<C: Collection>(_ all: C, _ body: (C.SubSequence) -> Void) {
  let middle = all.index(all.startIndex, offsetBy: all.count / 2)
  body(all[..<middle])
  body(all[middle...])
}

/// Gives a closure one of its own, which can throw, and one that is async.
public func handing(_ use: ((Int) throws -> String, @escaping (Int) async -> Int) -> String) -> String { use({ if $0 < 0 { throw KitchenError.empty }; return "\($0)!" }, { $0 * 2 }) }
public func both<T, U>(_ make: (T, U) -> (T, U), _ first: T, _ second: U) -> String { "\(make(first, second))" }

public func titles(_ recipes: [Recipe], _ path: KeyPath<Recipe, String>) -> String { recipes.map { $0[keyPath: path] }.joined(separator: " ") }
public func combine<T: Identifiable>(_ items: [T], _ join: (T, T) -> T) -> T? { items.dropFirst().reduce(items.first) { join($0!, $1) } }

/// Classes to inherit from, whose methods are those of whatever the object is.
/// Such a method has no symbol of its own, only one that finds it.
open class Tool {
  open var uses: Int = 0
  public required init() {}
  open func name() -> String { "tool" }
  open func use<T: CustomStringConvertible>(on target: T, times: Int = 1) -> String { uses += times; return "\(name()) on \(target)" }
  open func sharpen() async throws -> String { throw KitchenError.empty }
  open class func kind() -> String { "any" }
  public final func isUsed() -> Bool { uses > 0 }
  open var weight: Int { 1 }
  /// An object has no two labels of one name, so TypeScript cannot call it.
  open func join(part a: Int, part b: Int) -> Int { a + b }
}
open class Knife: Tool {
  open override func name() -> String { "knife" }
  open override func sharpen() async throws -> String { try await Task.sleep(nanoseconds: 1_000); return "sharp" }
  open override class func kind() -> String { "sharp" }
  open var grams = 90
  open override var weight: Int { get { grams } set { grams = newValue } }
  open override func join(part a: Int, part b: Int) -> Int { a * b }
}
open class PrettyEncoder: JSONEncoder, @unchecked Sendable {
  open override func encode<T: Encodable>(_ value: T) throws -> Data { outputFormatting = .prettyPrinted; return try super.encode(value) }
}
open class Box<Item> {
  open var item: Item
  public init(_ item: Item) { self.item = item }
  open func pair<Other>(with other: Other) -> (Item, Other) { (item, other) }
}
public func anyTool() -> Tool { Knife() }

/// A class with an open member of every kind, for TypeScript to override, and
/// below it Swift that uses each.
open class Ledger<Unit> {
  public let unit: Unit
  public required init(unit: Unit) { self.unit = unit }
  deinit { LedgerUse.farewells.append("\(opened()) \(total)") }
  open var total = 0
  open var rows: [String] = ["a", "b"]
  /// Lent, and not given: Swift reads it with a coroutine.
  @_borrowed open var note: String { "swift" }
  @_borrowed open var wide: (Int, Int, Int, Int) { (1, 2, 3, 4) }
  open subscript(row: Int) -> String { get { rows[row] } set { rows[row] = newValue } }
  open subscript<T: CustomStringConvertible>(tagged tag: T, count count: Int) -> [T] { get { Array(repeating: tag, count: count) } set { rows = newValue.map(\.description) } }
  open func many(_ all: (Int, Int, Int, Int, Int), _ size: CGSize, _ text: String, _ last: Int) -> Int { last }
  open func gather(_ a: Int, _ b: Int, _ c: Int, _ d: Int, _ e: Int, _ f: Int, _ g: Int, _ h: Int, _ i: Int) async -> Int { i }
  open func change(_ amount: inout Int, _ then: ((inout Int) -> Void)?) { amount += 1; then?(&amount) }
  open func add(_ amount: Int, times: Int = 1) -> Int { total += amount * times; return total }
  open func larger<T: Comparable>(_ value: T, than others: [T], scale: Double, isStrict: Bool) -> T { others.max() ?? value }
  open func pair<T>(_ value: T) -> (T, Unit) { (value, unit) }
  open func check(_ amount: Int) throws -> Bool { if amount < 0 { throw KitchenError.empty }; return amount > 10 }
  open func parse(_ text: String) throws(KitchenError) -> Int { guard let n = Int(text) else { throw .empty }; return n }
  open func fetch<T: Hashable>(_ key: T, from keys: Set<T>) async throws -> (T, Int) { (key, keys.count) }
  open func each(_ body: (Int) -> String) -> [String] { [body(1), body(2)] }
  open func keep(_ value: __owned [Unit]) -> [Unit] { value }
  open class func kind() -> String { "ledger" }
  open class var limit: Int { 10 }
  open func opened() -> String { "swift" }
  public func reset() { total = 0 }
}
/// Closes one of its superclass's members.
open class ClosedLedger: Ledger<Int> {
  public override func opened() -> String { "closed" }
}
public class NotOpen { public init() {} }

public enum LedgerUse {
  static var farewells: [String] = []
  /// What each that has gone said, since this was last asked.
  public static func takeFarewells() -> [String] { defer { farewells = [] }; return farewells }
  public static func total<U>(_ l: Ledger<U>) -> Int { l.total }
  public static func setTotal<U>(_ l: Ledger<U>, to n: Int) { l.total = n }
  public static func appendRow<U>(_ l: Ledger<U>, _ row: String) { l.rows.append(row) }
  public static func note<U>(_ l: Ledger<U>) -> String { l.note }
  public static func wide<U>(_ l: Ledger<U>) -> Int { l.wide.0 * 1000 + l.wide.1 * 100 + l.wide.2 * 10 + l.wide.3 }
  public static func row<U>(_ l: Ledger<U>, _ i: Int) -> String { l[i] }
  public static func extendRow<U>(_ l: Ledger<U>, _ i: Int, by text: String) { l[i] += text }
  public static func tagged<U>(_ l: Ledger<U>) -> String { l[tagged: "x", count: 2].append("y"); return "\(l[tagged: 1.5, count: 1]) \(l.rows)" }
  public static func change<U>(_ l: Ledger<U>) -> [Int] { var (a, b) = (1, 1); l.change(&a) { $0 *= 10 }; l.change(&b, nil); return [a, b] }
  public static func many<U>(_ l: Ledger<U>) -> Int { l.many((1, 2, 3, 4, 5), CGSize(width: 6, height: 7), "eight is a long text", 9) }
  public static func add<U>(_ l: Ledger<U>, _ n: Int) -> Int { l.add(n, times: 3) }
  public static func larger<U>(_ l: Ledger<U>) -> String { "\(l.larger(1, than: [2, 3], scale: 0.5, isStrict: true)) \(l.larger("a", than: ["b"], scale: 1.5, isStrict: false))" }
  public static func pair<U>(_ l: Ledger<U>) -> String { "\(l.pair(7))" }
  public static func check<U>(_ l: Ledger<U>, _ n: Int) -> String { do { return "\(try l.check(n))" } catch { return "threw \(error)" } }
  public static func parse<U>(_ l: Ledger<U>, _ text: String) -> String { do { return "\(try l.parse(text))" } catch { return "threw \(error)" } }
  public static func fetch<U>(_ l: Ledger<U>) async -> String { do { return "\(try await l.fetch("k", from: ["k", "l"]))" } catch { return "threw \(error)" } }
  public static func each<U>(_ l: Ledger<U>) -> [String] { l.each { "#\($0)" } }
  public static func keep<U>(_ l: Ledger<U>) -> Int { l.keep([l.unit, l.unit]).count }
  public static func kind<U>(_ l: Ledger<U>) -> String { "\(type(of: l).kind()) \(type(of: l).limit)" }
  public static func another<U>(_ l: Ledger<U>, _ unit: U) -> Ledger<U> { type(of: l).init(unit: unit) }
  public static func onAnotherThread<U>(_ l: Ledger<U>) async -> Int { await withCheckedContinuation { c in Thread.detachNewThread { c.resume(returning: l.add(1)) } } }
}
/// Keeps what it is given.
public final class LedgerShelf {
  public var ledgers: [Ledger<String>] = []
  public init() {}
  public func put(_ l: Ledger<String>) { ledgers.append(l) }
  public func take() -> Ledger<String>? { ledgers.popLast() }
  public func total() -> Int { ledgers.reduce(0) { $0 + $1.total } }
}
