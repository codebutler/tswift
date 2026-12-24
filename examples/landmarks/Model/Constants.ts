/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
Constant values that the app defines.
*/

import { ShapeStyle } from "tswift/SwiftUI";

const landmarkGridPadding = 8;
const minimumLandmarkWidth = 120;
const landmarkGridWidth = minimumLandmarkWidth * 4 + 5 * landmarkGridPadding;

export const Constants = {
  // App-wide constants
  cornerRadius: 15,
  leadingContentInset: 26,
  standardPadding: 14,
  landmarkImagePadding: 14,
  safeAreaPadding: 30,
  titleTopPadding: 8,
  titleBottomPadding: -4,

  // Collection grid constants
  collectionGridSpacing: 14,
  collectionGridWidth: landmarkGridWidth,
  collectionGridItemMinSize: 220,
  collectionGridItemMaxSize: 290,
  collectionGridItemCornerRadius: 8,

  // Collection detail constants
  textEditorHeight: 88,
  minimumLandmarkWidth,

  // Landmark grid constants
  landmarkGridPadding,
  landmarkGridWidth,
  landmarkGridSpacing: 14,
  landmarkGridItemMinSize: 240,
  landmarkGridItemMaxSize: 320,
  landmarkGridItemEditingMinSize: 180,
  landmarkGridItemEditingMaxSize: 240,

  // Landmark detail constants
  mapAspectRatio: 1.2,

  // Landmark featured item constants
  learnMorePadding: 6,
  learnMoreBottomPadding: 40,

  // Landmark list constants
  landmarkListItemAspectRatio: 1.4,
  landmarkListPercentOfHeight: 0.2,
  landmarkListMinimumHeight: 140,

  // Landmark selection constants
  landmarkSelectionImageSize: { width: 48, height: 48 },
  landmarkSelectionImageCornerRadius: 8,

  // Badge constants
  badgeSize: 52,
  badgeGlassSpacing: 16,
  badgeSpacing: 14,
  badgeButtonTopSpacing: 20,
  badgeShowHideButtonWidth: 24,
  badgeShowHideButtonHeight: 32,
  toggleButtonFontSize: 17,
  hexagonSize: 48,
  badgeImagePadding: 12,
  badgeCornerRadius: 24,
  badgeFrameWidth: 74,
  badgeProgressViewWidth: 48,
  earnedBadgeSize: 60,
  earnedHexagonSize: 56,

  // Style
  editingBackgroundStyle: ShapeStyle.windowBackground,
};
