/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that lets a person edit a collection's title, description, and list of landmarks.
*/

import {
  bind,
  type Binding,
  Button,
  Color,
  Edge,
  Font,
  HStack,
  RoundedRectangle,
  Spacer,
  Text,
  TextEditor,
  TextField,
  TextFieldStyle,
  View,
  Visibility,
  VStack,
  when,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { LandmarkCollection } from "@examples/landmarks/Model/LandmarkCollection";
import { LandmarksGrid } from "@examples/landmarks/Views/Landmarks/Landmark Grid/LandmarksGrid";

/** A view that lets a person edit a collection's title, description, and list of landmarks. */
export class CollectionDetailEditingView extends View {
  constructor(
    private readonly collection: LandmarkCollection,
    private readonly bindings: {
      isShowingLandmarksSelection: Binding<boolean>;
      isShowingDeleteConfirmation: Binding<boolean>;
    },
  ) {
    super();
  }

  body() {
    const { collection } = this;
    const { isShowingLandmarksSelection } = this.bindings;
    const shape = { in: RoundedRectangle({ cornerRadius: Constants.cornerRadius }) };
    return VStack(() => [
      HStack(() => [Text("Title"), Spacer()])
        .foregroundColor(Color.secondary)
        .font(Font.title2)
        .fontWeight(Font.Weight.semibold)
        .padding(Edge.Set.bottom, collection.isFavoritesCollection ? 0 : -2)
        .padding([Edge.Set.top]),

      VStack(() =>
        when(
          collection.isFavoritesCollection,
          () =>
            HStack(() => [
              Text({ verbatim: collection.name }).font(Font.largeTitle),
              Spacer(),
            ]).padding(),
          () =>
            TextField("Name", { text: bind(collection, "name") })
              .padding()
              .textFieldStyle(TextFieldStyle.plain),
        ),
      ).background(Constants.editingBackgroundStyle, shape),

      HStack(() => [Text("Description"), Spacer()])
        .foregroundColor(Color.secondary)
        .font(Font.title2)
        .fontWeight(Font.Weight.semibold)
        .padding(Edge.Set.bottom, -2) // Adjust the vertical padding due to the TextEditor.
        .padding([Edge.Set.top]),

      when(!collection.isFavoritesCollection, () =>
        VStack(() =>
          TextEditor({ text: bind(collection, "description") })
            .scrollContentBackground(Visibility.hidden)
            .frame({ height: Constants.textEditorHeight })
            .padding(),
        ).background(Constants.editingBackgroundStyle, shape),
      ),

      HStack(() => [Text("Landmarks"), Spacer()])
        .foregroundColor(Color.secondary)
        .font(Font.title2)
        .fontWeight(Font.Weight.semibold)
        .padding([Edge.Set.top]),

      VStack(() => [
        HStack(() => [
          Spacer(),
          Button("Select", () => {
            isShowingLandmarksSelection.value = !isShowingLandmarksSelection.value;
          }).padding([Edge.Set.top, Edge.Set.leading, Edge.Set.trailing]),
        ]),
        new LandmarksGrid({ landmarks: bind(collection, "landmarks"), forEditing: true }).padding([
          Edge.Set.leading,
          Edge.Set.trailing,
          Edge.Set.bottom,
        ]),
      ]).background(Constants.editingBackgroundStyle, shape),
    ]).padding([Edge.Set.leading, Edge.Set.trailing], Constants.leadingContentInset);
  }
}
