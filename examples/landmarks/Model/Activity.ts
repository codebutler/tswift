/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
An enumeration of activities people complete to earn a badge.
*/

import { LocalizedStringResource } from "tswift/Foundation";

const comment = "Description of an activity that people can select in Activities tab.";

/** An activity that counts toward a badge. */
export class Activity {
  static readonly takePhoto = new Activity(
    "takePhoto",
    LocalizedStringResource("Take a photo", { comment }),
  );
  static readonly readDescription = new Activity(
    "readDescription",
    LocalizedStringResource("Read the landmark description", { comment }),
  );
  static readonly findNature = new Activity(
    "findNature",
    LocalizedStringResource("Find a cool piece of nature", { comment }),
  );
  static readonly drawSketch = new Activity(
    "drawSketch",
    LocalizedStringResource("Draw a sketch of this landmark", { comment }),
  );

  private constructor(
    readonly id: string,
    readonly description: LocalizedStringResource,
  ) {}
}
