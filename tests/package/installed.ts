/** Run by CI in an empty project that the packed package was installed in. It is
 *  here, and not in the workflow, for `tsc` to check. */
import { asSwift } from "tswift";
import { hostingView, Text } from "tswift/SwiftUI";

if (asSwift("hello").uppercased() !== "HELLO") throw new Error("Swift gave something else");
if (hostingView(Text("Hello")).intrinsicContentSize.width <= 0)
  throw new Error("SwiftUI drew nothing");
console.log("the installed package works");
