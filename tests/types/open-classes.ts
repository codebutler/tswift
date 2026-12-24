/** Each class that Apple lets others extend can be extended in TypeScript. */
import {
  JSONDecoder,
  JSONEncoder,
  PropertyListDecoder,
  PropertyListEncoder,
} from "tswift/Foundation";
import { asObjC } from "tswift";
import {
  NSHostingController,
  NSHostingSceneRepresentation,
  NSHostingView,
  type View,
} from "tswift/SwiftUI";
import { NSView } from "tswift/objc/AppKit/NSView";
import { NSViewController } from "tswift/objc/AppKit/NSViewController";

export class Decoder extends JSONDecoder {
  override get allowsJSON5() {
    return true;
  }
}
export class Encoder extends JSONEncoder {
  // @ts-expect-error `keyEncodingStrategy` is not a number.
  override get keyEncodingStrategy() {
    return 5;
  }
}
export class ListDecoder extends PropertyListDecoder {}
export class ListEncoder extends PropertyListEncoder {
  // @ts-expect-error There is nothing of this name to override.
  override encoded() {
    return 5;
  }
}
export class Representation extends NSHostingSceneRepresentation {}
export class Controller extends NSHostingController {}
export class Host extends NSHostingView {}

export class Both extends asObjC(NSHostingView, NSView) {
  override get isFlipped() {
    return true;
  }
  override get firstTextLineCenter() {
    return null;
  }
  readonly shown: View = this.rootView;
}
export class Shown extends asObjC(NSHostingController, NSViewController) {
  override viewDidLoad() {
    super.viewDidLoad();
  }
}
