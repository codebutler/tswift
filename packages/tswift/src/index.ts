/** What a program uses with any of Apple's modules. Those are `tswift/SwiftUI`,
 *  `tswift/Foundation` and the others of Swift's, and `tswift/objc/AppKit` and
 *  the others of Objective-C's; what an app writes SwiftUI with is in the first. */
export { type App, launchApp, type LaunchOptions } from "./application";
export { SwiftError } from "./runtime/swift-error";
export { asObjC, asSwift, type Case, caseOf, equal, keyPath, specialized } from "./swiftui/swift";
export type { Inout, Metatype, SwiftMetatype } from "./swiftui/types";
