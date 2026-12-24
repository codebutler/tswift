// A library that uses another that is not Apple's.
import testownlibrary

public struct Menu {
  public let book: Cookbook
  public init(_ courses: [Recipe]) { book = Cookbook(recipes: courses) }
}
extension Recipe { public func doubled(times: Int = [1, 2].count) -> Recipe { scaled(by: Double(times)) } }
