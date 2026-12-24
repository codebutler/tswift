/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
An enumeration of badges that people can earn by completing activities at a landmark.
*/

import { LocalizedStringResource } from "tswift/Foundation";
import { Color } from "tswift/SwiftUI";

interface BadgeStyle {
  readonly name: string;
  readonly symbolName: string;
  readonly fontSize: number;
  readonly earnedFontSize: number;
  readonly color: Color;
}

/** A badge for completing the activities at a landmark. */
export class Badge {
  static readonly greatBarrierReef = new Badge("greatBarrierReef", {
    name: "GREAT_BARRIER_REEF_NAME",
    symbolName: "fish.fill",
    fontSize: 20,
    earnedFontSize: 24,
    color: Color.cyan,
  });
  static readonly niagaraFalls = new Badge("niagaraFalls", {
    name: "NIAGARA_FALLS_NAME",
    symbolName: "ferry.fill",
    fontSize: 18,
    earnedFontSize: 22,
    color: Color.cyan,
  });
  static readonly saharaDesert = new Badge("saharaDesert", {
    name: "SAHARA_DESERT_NAME",
    symbolName: "sun.max.fill",
    fontSize: 26,
    earnedFontSize: 30,
    color: Color.orange,
  });
  static readonly mountFuji = new Badge("mountFuji", {
    name: "MOUNT_FUJI_NAME",
    symbolName: "mountain.2.fill",
    fontSize: 18,
    earnedFontSize: 22,
    color: Color.blue,
  });
  static readonly amazonRainforest = new Badge("amazonRainforest", {
    name: "AMAZON_RAINFOREST_NAME",
    symbolName: "bird.fill",
    fontSize: 18,
    earnedFontSize: 22,
    color: Color.green,
  });
  static readonly southShetlandIslands = new Badge("southShetlandIslands", {
    name: "SOUTH_SHETLAND_ISLANDS_NAME",
    symbolName: "snowflake",
    fontSize: 28,
    earnedFontSize: 32,
    color: Color.blue,
  });
  static readonly rockyMountains = new Badge("rockyMountains", {
    name: "ROCKY_MOUNTAINS_NAME",
    symbolName: "tree.fill",
    fontSize: 18,
    earnedFontSize: 22,
    color: Color.mint,
  });

  readonly badgeName: LocalizedStringResource;
  readonly symbolName: string;
  readonly badgeColor: Color;

  private constructor(
    readonly id: string,
    private readonly style: BadgeStyle,
  ) {
    this.badgeName = LocalizedStringResource(style.name, { table: "LandmarkData" });
    this.symbolName = style.symbolName;
    this.badgeColor = style.color;
  }

  fontSize({ forEarnedView = false } = {}): number {
    return forEarnedView ? this.style.earnedFontSize : this.style.fontSize;
  }
}
