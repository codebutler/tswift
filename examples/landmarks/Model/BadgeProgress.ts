/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A class that tracks progress toward earning a badge.
*/

import { Observable } from "tswift/SwiftUI";
import type { Activity } from "@examples/landmarks/Model/Activity";

export class BadgeProgress extends Observable {
  constructor(private progress: ReadonlyMap<Activity, boolean>) {
    super();
  }

  isCompleted(activity: Activity): boolean {
    return this.progress.get(activity) ?? false;
  }

  get activities(): Activity[] {
    return [...this.progress.keys()];
  }

  get earned(): boolean {
    return [...this.progress.values()].every((completed) => completed);
  }

  add(activity: Activity): void {
    this.progress = new Map([...this.progress, [activity, true]]);
  }

  remove(activity: Activity): void {
    this.progress = new Map([...this.progress, [activity, false]]);
  }
}
