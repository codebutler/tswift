/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view with a toggle button that shows or hides earned badges in a vertical layout.
*/

import type { LocalizedStringResource } from "tswift/Foundation";
import { equal } from "tswift";
import {
  Button,
  Color,
  Font,
  ForEach,
  Glass,
  GlassEffectContainer,
  HorizontalAlignment,
  HStack,
  Image,
  Label,
  LabelStyle,
  PrimitiveButtonStyle,
  ScenePhase,
  Shape,
  Spacer,
  Text,
  View,
  ViewModifier,
  VStack,
  when,
  withAnimation,
  ZStack,
} from "tswift/SwiftUI";
import type { Badge } from "@examples/landmarks/Model/Badge";
import { Constants } from "@examples/landmarks/Model/Constants";
import { ModelData } from "@examples/landmarks/Model/ModelData";

/** A view with a toggle button that shows or hides earned badges in a vertical layout. */
export class BadgesView extends View {
  private readonly scenePhase = this.environmentValue<ScenePhase>("scenePhase");
  readonly isExpanded = this.state(false);
  private readonly glass = this.namespace();

  body() {
    const modelData = this.model(ModelData);
    // Organizes the badges and toggle button to animate together.
    return (
      GlassEffectContainer({ spacing: Constants.badgeGlassSpacing }, () =>
        VStack(
          { alignment: HorizontalAlignment.center, spacing: Constants.badgeButtonTopSpacing },
          () => [
            when(this.isExpanded.value, () =>
              VStack({ spacing: Constants.badgeSpacing }, () =>
                ForEach(modelData.earnedBadges, (badge) =>
                  new BadgeLabel(badge)
                    .glassEffect(Glass.regular, {
                      in: Shape.rect({ cornerRadius: Constants.badgeCornerRadius }),
                    })
                    .glassEffectID(badge.id, { in: this.glass.value }),
                ),
              ),
            ),
            Button(
              {
                action: () =>
                  withAnimation(() => {
                    this.isExpanded.value = !this.isExpanded.value;
                  }),
              },
              () =>
                new ToggleBadgesLabel(this.isExpanded.value).frame({
                  width: Constants.badgeShowHideButtonWidth,
                  height: Constants.badgeShowHideButtonHeight,
                }),
            )
              .buttonStyle(PrimitiveButtonStyle.glass)
              .tint(Color.clear)
              .glassEffectID("togglebutton", { in: this.glass.value }),
          ],
        ).frame({ width: Constants.badgeFrameWidth }),
      )
        // Hides the badges when the app returns from the background.
        .onChange({ of: this.scenePhase.value }, (_, newPhase) => {
          if (!equal(newPhase, ScenePhase.active)) this.isExpanded.value = false;
        })
        // Keeps the badges from appearing mid-animation when the view comes back.
        .onDisappear(() => {
          this.isExpanded.value = false;
        })
    );
  }
}

class BadgeLabel extends View {
  readonly #badge: Badge;

  constructor(badge: Badge) {
    super();
    this.#badge = badge;
  }

  body() {
    const badge = this.#badge;
    const badgeName: LocalizedStringResource = badge.badgeName;
    return (
      Image({ systemName: badge.symbolName })
        .foregroundStyle(Color.white)
        .font(Font.system({ size: badge.fontSize() }))
        .fontWeight(Font.Weight.medium)
        .frame({ width: Constants.badgeSize, height: Constants.badgeSize })
        .background(() =>
          Image({ systemName: "hexagon.fill" })
            .foregroundStyle(badge.badgeColor)
            .font(Font.system({ size: Constants.hexagonSize }))
            .frame({ width: Constants.badgeSize, height: Constants.badgeSize }),
        )
        .padding(Constants.badgeImagePadding)
        .accessibilityLabel(Text(badgeName))
    );
  }
}

class ToggleBadgesLabel extends View {
  constructor(readonly isExpanded: boolean) {
    super();
  }

  body() {
    return (
      Label(this.isExpanded ? "Hide Badges" : "Show Badges", {
        systemImage: this.isExpanded ? "xmark" : "hexagon.fill",
      })
        .foregroundStyle(Color("badgeShowHideColor"))
        .labelStyle(LabelStyle.iconOnly)
        .font(Font.system({ size: Constants.toggleButtonFontSize }))
        .fontWeight(Font.Weight.medium)
        .imageScale(Image.Scale.large)
    );
  }
}

class ShowsBadgesViewModifier extends ViewModifier {
  body(content: View) {
    return ZStack(() => [
      content,
      HStack(() => [Spacer(), VStack(() => [Spacer(), new BadgesView().padding()])]),
    ]);
  }
}

/** Places `BadgesView` over a view, in the lower trailing corner. */
export const showsBadges = (): ViewModifier => new ShowsBadgesViewModifier();
