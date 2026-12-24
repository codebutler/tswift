/** `tswift/SwiftUI`: Apple's module, and what an app writes SwiftUI with in
 *  place of what Swift's compiler does. Where both have a name, a program means
 *  one thing by it, as in Swift. */
import * as Apple from "../../generated/api/SwiftUI";
import {
  type Binding as BindingTo,
  View as WrittenView,
  ViewModifier as WrittenModifier,
} from "./view";

export * from "../../generated/api/SwiftUI";

/** A class to extend, for a view of your own, and the type of any view. */
export const View = WrittenView;
export type View = Apple.View;
/** A class to extend, for a modifier of your own, and the type of any. */
export const ViewModifier = WrittenModifier;
export type ViewModifier = Apple.ViewModifier;

export { ForEach, type ForEachOptions } from "./for-each";
export { bind, type ModelClass, Observable, State } from "./view";
/** A binding to a `T`: what a view is given to read and change a value. */
export type Binding<T = unknown> = BindingTo<T>;
export const Binding = Apple.Binding;

export { hostingView } from "./hosting-view";
export { localized, localizedKey } from "./localized";
export { preferenceKey } from "./preference-key";
export { when } from "./when";
export { launchScenes, type SceneApp } from "../scene-app";
