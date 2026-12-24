/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
View modifiers that stretch a view in a scroll view when a person scrolls beyond the top bounds.
*/

import { CGFloat } from "tswift/CoreGraphics";
import { Edge, Observable, type View, ViewModifier } from "tswift/SwiftUI";
import { ModelData } from "@examples/landmarks/Model/ModelData";

class FlexibleHeaderGeometry extends Observable {
  offset = 0;
}

/** Stretches content when the containing geometry offset changes. */
class FlexibleHeaderContentModifier extends ViewModifier {
  body(content: View) {
    const { offset } = this.model(FlexibleHeaderGeometry);
    return (
      content
        .frame({ height: this.model(ModelData).windowSize.height / 2 - offset })
        .padding(Edge.Set.bottom, offset)
        .offset({ y: offset })
    );
  }
}

/** Tracks scroll view geometry to stretch a view with `FlexibleHeaderContentModifier`. */
class FlexibleHeaderScrollViewModifier extends ViewModifier {
  private readonly geometry = this.state(() => new FlexibleHeaderGeometry());

  body(content: View) {
    const geometry = this.geometry.value;
    return (
      content
        .onScrollGeometryChange({
          for: CGFloat,
          of: ({ contentOffset, contentInsets }) =>
            Math.min(contentOffset.y + contentInsets.top, 0),
          action: (_, offset) => {
            geometry.offset = offset;
          },
        })
        .environment(geometry)
    );
  }
}

/** For the scroll view that holds a flexible header. */
export const flexibleHeaderScrollView = (): ViewModifier => new FlexibleHeaderScrollViewModifier();

/** For the header itself. */
export const flexibleHeaderContent = (): ViewModifier => new FlexibleHeaderContentModifier();
