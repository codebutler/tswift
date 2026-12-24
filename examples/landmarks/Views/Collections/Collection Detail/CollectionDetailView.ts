/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a landmark collection's details, with an option to edit.
*/

import { equal } from "tswift";
import {
  AnyTransition,
  Axis,
  bind,
  Button,
  ButtonRole,
  Color,
  ColorScheme,
  type DismissAction,
  HStack,
  Image,
  localizedKey,
  ScrollView,
  Text,
  ToolbarDefaultItemKind,
  ToolbarItem,
  ToolbarItemPlacement,
  Transition,
  View,
  when,
  withAnimation,
} from "tswift/SwiftUI";
import { SymbolEffect } from "tswift/Symbols";
import { NSColor } from "tswift/objc/AppKit/NSColor";
import type { LandmarkCollection } from "@examples/landmarks/Model/LandmarkCollection";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import { LandmarksSelectionList } from "@examples/landmarks/Views/Landmarks/Landmark Selection/LandmarksSelectionList";
import { CollectionDetailDisplayView } from "@examples/landmarks/Views/Collections/Collection Detail/CollectionDetailDisplayView";
import { CollectionDetailEditingView } from "@examples/landmarks/Views/Collections/Collection Detail/CollectionDetailEditingView";

/** A view that shows a landmark collection's details, with an option to edit. */
export class CollectionDetailView extends View {
  private readonly dismissal = this.environmentValue<DismissAction>("dismiss");
  private readonly scheme = this.environmentValue<ColorScheme>("colorScheme");
  readonly isEditing = this.state(false);
  readonly isShowingLandmarksSelection = this.state(false);
  readonly isShowingDeleteConfirmation = this.state(false);

  constructor(private readonly collection: LandmarkCollection) {
    super();
  }

  body() {
    const { collection, isEditing, isShowingLandmarksSelection, isShowingDeleteConfirmation } =
      this;
    const modelData = this.model(ModelData);
    const usesFill = isEditing.value && equal(this.scheme.value, ColorScheme.light);
    return (
      ScrollView(Axis.Set.vertical, () =>
        HStack(() =>
          when(
            isEditing.value,
            () =>
              new CollectionDetailEditingView(collection, {
                isShowingLandmarksSelection,
                isShowingDeleteConfirmation,
              }),
            () => new CollectionDetailDisplayView(collection),
          ),
        ).frame({ minWidth: 0, maxWidth: Infinity, minHeight: 0, maxHeight: Infinity }),
      )
        .background(
          Color({
            nsColor: usesFill ? NSColor.secondarySystemFillColor : NSColor.windowBackgroundColor,
          }),
        )
        .navigationBarBackButtonHidden(isEditing.value)
        .toolbar({ removing: ToolbarDefaultItemKind.title })
        .sheet({ isPresented: isShowingLandmarksSelection }, () =>
          new LandmarksSelectionList(bind(collection, "landmarks")).frame({
            minWidth: 200,
            minHeight: 400,
          }),
        )
        .toolbar(() => [
          when(isEditing.value && !collection.isFavoritesCollection, () =>
            ToolbarItem({ placement: ToolbarItemPlacement.secondaryAction }, () =>
              this.deleteButton(modelData),
            ),
          ),
          ToolbarItem({ placement: ToolbarItemPlacement.automatic }, () =>
            Button(
              {
                action: () =>
                  withAnimation(() => {
                    isEditing.value = !isEditing.value;
                  }),
              },
              () =>
                when(
                  isEditing.value,
                  () => Image({ systemName: "checkmark" }).transition(editButtonTransition()),
                  () =>
                    Text("Edit", {
                      comment: "The text label on a button to switch to editor mode.",
                    }),
                ),
            ),
          ),
        ])
    );
  }

  private deleteButton(modelData: ModelData) {
    const { isEditing, isShowingDeleteConfirmation } = this;
    const dismiss = this.dismissal.value;
    return Button(
      {
        role: ButtonRole.destructive,
        action: () => {
          isShowingDeleteConfirmation.value = true;
        },
      },
      () => Image({ systemName: "trash" }).foregroundStyle(Color.red),
    ).confirmationDialog("Delete?", {
      isPresented: isShowingDeleteConfirmation,
      presenting: this.collection,
      actions: (collection: LandmarkCollection) => [
        Button(
          {
            role: ButtonRole.destructive,
            action: () => {
              modelData.removeCollection(collection);
              isEditing.value = false;
              dismiss.callAsFunction();
            },
          },
          () =>
            Text("Delete", {
              comment:
                "Delete button shown in an alert asking for confirmation to delete the collection.",
            }),
        ),
        Button("Keep", () => {
          isShowingDeleteConfirmation.value = false;
        }),
      ],
      message: (collection: LandmarkCollection) =>
        Text(localizedKey`Select Delete to permanently remove ‘${collection.name}’.`, {
          comment:
            "Message in an alert asking the person whether they want to delete a collection with a given name.",
        }),
    });
  }
}

const editButtonTransition = (): AnyTransition =>
  AnyTransition.asymmetric({
    insertion: AnyTransition(Transition.symbolEffect(SymbolEffect.drawOn)),
    removal: AnyTransition.opacity,
  });
