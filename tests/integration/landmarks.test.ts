import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import { BadgesView, showsBadges } from "@examples/landmarks/Views/Badges/BadgesView";
import { CollectionDetailView } from "@examples/landmarks/Views/Collections/Collection Detail/CollectionDetailView";
import { LandmarkDetailInspectorView } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkDetailInspectorView";
import { LandmarkDetailView } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkDetailView";
import { LandmarksSelectionList } from "@examples/landmarks/Views/Landmarks/Landmark Selection/LandmarksSelectionList";
import { LandmarksSplitView } from "@examples/landmarks/Views/Landmarks Split View/LandmarksSplitView";
import { NavigationOptions } from "@examples/landmarks/Views/Landmarks Split View/NavigationOptions";
import { bind, hostingView, NavigationStack, type View as AnyView } from "tswift/SwiftUI";
import { runMainLoopUntilIdle } from "tswift/internal/application";
import { View } from "tswift/internal/swiftui/view";
import type { SwiftValueHolder } from "tswift/internal/value";
import { objc } from "tswift/objc";

interface Window {
  contentView: object | null;
  layoutIfNeeded(): void;
}

/**
 * Every screen of the port, without a photograph: those come from Apple's
 * sample. A body or closure that throws leaves a hole in the window and says so
 * on the console, which is what these look for.
 */
describe("Landmarks", () => {
  const bodies: View[] = [];
  let model: ModelData;
  let window: Window;
  let evaluate: Mock<View["evaluate"]>;
  let errors: Mock<typeof console.error>;

  beforeEach(() => {
    objc.import("AppKit");
    bodies.length = 0;
    model = new ModelData();
    model.windowSize = { width: 1000, height: 900 };
    window = objc.NSWindow.alloc()
      .initWithContentRect_styleMask_backing_defer_(
        { x: 0, y: 0, width: 1000, height: 900 },
        0,
        2,
        false,
      ) as unknown as Window;
    errors = spyOn(console, "error");
    const run = View.prototype.evaluate;
    evaluate = spyOn(View.prototype, "evaluate").mockImplementation(function (this: View) {
      bodies.push(this);
      return run.call(this);
    });
  });

  afterEach(() => {
    window.contentView = null;
    settle();
    evaluate.mockRestore();
    errors.mockRestore();
  });

  function settle(): void {
    for (let i = 0; i < 5; i++) runMainLoopUntilIdle(50);
    window.layoutIfNeeded();
  }

  /** Let everything settle. What ran, by name, and nothing may have thrown. */
  function ran(): string[] {
    settle();
    expect(errors.mock.calls).toEqual([]);
    return [...new Set(bodies.map((view) => view.constructor.name))];
  }

  /** What runs to show a screen. */
  function show(view: AnyView): string[] {
    bodies.length = 0;
    window.contentView = hostingView(
      NavigationStack(() => view)
        .modifier(showsBadges())
        .environment(model) as SwiftValueHolder,
    );
    return ran();
  }

  /** The view of a class that ran last, to change its state. */
  function shown<T extends View>(cls: abstract new (...args: never[]) => T): T {
    return bodies.findLast((view): view is T => view instanceof cls)!;
  }

  test("the whole window", () => {
    window.contentView = hostingView(
      new LandmarksSplitView().environment(model) as SwiftValueHolder,
    );
    expect(ran()).toContain("LandmarksSplitView");
  });

  test("the pages in the sidebar", () => {
    const { landmarks, map, collections } = NavigationOptions;
    expect(show(landmarks.viewForPage())).toEqual(
      expect.arrayContaining([
        "LandmarkFeaturedItemView",
        "ContinentTitleView",
        "LandmarkListItemView",
        "BadgesView",
      ]),
    );
    expect(show(map.viewForPage())).toContain("MapView");
    model.toggleFavorite(model.landmarks[0]!);
    expect(show(collections.viewForPage())).toEqual(
      expect.arrayContaining(["LandmarkListItemView", "CollectionsGrid", "CollectionListItemView"]),
    );
  });

  test("the badges", () => {
    show(NavigationOptions.landmarks.viewForPage());
    shown(BadgesView).isExpanded.value = true;
    expect(ran()).toContain("BadgeLabel");
  });

  test.each(new ModelData().landmarks.map(({ id }, i) => [id, i] as const))(
    "landmark %i, and what its inspector says",
    (_id, i) => {
      const landmark = model.landmarks[i]!;
      expect(show(new LandmarkDetailView(landmark))).toEqual(
        expect.arrayContaining([
          "LandmarkDetailView",
          "LandmarkFavoriteButton",
          "LandmarkCollectionsMenu",
        ]),
      );
      expect(
        show(
          new LandmarkDetailInspectorView(landmark, bind(model, "isLandmarkInspectorPresented")),
        ),
      ).toEqual(expect.arrayContaining(["LandmarkInspectorFormView", "LandmarkDetailMapView"]));
      shown(LandmarkDetailInspectorView).selectedSegment.value = "activities";
      expect(ran()).toEqual(
        expect.arrayContaining(
          landmark.badge
            ? ["LandmarkInspectorBadgeView", "BadgeProgressView"]
            : ["LandmarkInspectorBadgeView"],
        ),
      );
    },
  );

  test("a collection, edited", () => {
    const collection = model.userCollections.find(({ landmarks }) => landmarks.length > 0)!;
    expect(show(new CollectionDetailView(collection))).toEqual(
      expect.arrayContaining(["CollectionDetailDisplayView", "LandmarkGridItemView"]),
    );
    shown(CollectionDetailView).isEditing.value = true;
    expect(ran()).toContain("CollectionDetailEditingView");
    shown(CollectionDetailView).isShowingDeleteConfirmation.value = true;
    ran();
    expect(show(new LandmarksSelectionList(bind(collection, "landmarks")))).toContain(
      "LandmarksSelectionListItem",
    );
  });
});
