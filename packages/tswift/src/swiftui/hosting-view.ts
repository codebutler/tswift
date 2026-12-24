import { NSHostingView, type View } from "../../generated/api/SwiftUI";
import { NSView } from "../../generated/objc/AppKit/NSView";
import type { SwiftValueHolder } from "../value";
import { asObjC } from "./swift";

/** A SwiftUI view as an `NSView`, to put in an AppKit window. */
export function hostingView(view: SwiftValueHolder): NSView {
  return asObjC(NSHostingView({ rootView: view as View }), NSView);
}
