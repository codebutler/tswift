/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A class the app uses to store and manage model data.
*/

import { String } from "tswift/Swift";
import { NavigationPath, Observable } from "tswift/SwiftUI";
import type { CGSize } from "tswift/__C";
import type { MKMapItem } from "tswift/objc/MapKit/MKMapItem";
import { MKMapItemIdentifier } from "tswift/objc/MapKit/MKMapItemIdentifier";
import { MKMapItemRequest } from "tswift/objc/MapKit/MKMapItemRequest";
import type { Badge } from "@examples/landmarks/Model/Badge";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { LandmarkCollection } from "@examples/landmarks/Model/LandmarkCollection";
import * as LandmarkCollectionData from "@examples/landmarks/Model/LandmarkCollectionData";
import * as LandmarkData from "@examples/landmarks/Model/LandmarkData";
import type { LocationFinder } from "@examples/landmarks/Model/LocationFinder";

const comment = "The name of a continent.";

export class Continent {
  static readonly africa = new Continent("Africa");
  static readonly antarctica = new Continent("Antarctica");
  static readonly asia = new Continent("Asia");
  static readonly australiaOceania = new Continent("Australia/Oceania");
  static readonly europe = new Continent("Europe");
  static readonly northAmerica = new Continent("North America");
  static readonly southAmerica = new Continent("South America");

  private constructor(readonly rawValue: string) {}

  get name(): string {
    return String({ localized: this.rawValue, comment });
  }
}

export class ModelData extends Observable {
  static readonly orderedContinents = [
    Continent.asia,
    Continent.africa,
    Continent.antarctica,
    Continent.australiaOceania,
    Continent.europe,
    Continent.northAmerica,
    Continent.southAmerica,
  ];

  landmarks: readonly Landmark[] = [];
  landmarksByContinent: ReadonlyMap<Continent, readonly Landmark[]> = new Map();
  featuredLandmark: Landmark | null = null;
  selectedLandmark: Landmark | null = null;

  favoritesCollection!: LandmarkCollection;
  userCollections: readonly LandmarkCollection[] = [];
  landmarksById: ReadonlyMap<number, Landmark> = new Map();
  mapItemsByLandmarkId: ReadonlyMap<number, MKMapItem> = new Map();

  locationFinder: LocationFinder | null = null;
  searchString = "";
  windowSize: CGSize = { width: 0, height: 0 };

  private presentsInspector = false;
  private navigationPath = NavigationPath();

  constructor() {
    super();
    this.loadLandmarks();
    this.loadCollections();
    void this.fetchMapItems(this.landmarks)
      .then((items) => {
        this.mapItemsByLandmarkId = items;
      });
  }

  /** The inspector has nothing to show without a landmark. */
  get isLandmarkInspectorPresented(): boolean {
    return this.presentsInspector;
  }
  set isLandmarkInspectorPresented(isPresented) {
    this.presentsInspector = isPresented && this.selectedLandmark !== null;
  }

  /** Going back closes the inspector. */
  get path(): NavigationPath {
    return this.navigationPath;
  }
  set path(path) {
    const goesBack = path.count < this.navigationPath.count;
    this.navigationPath = path;
    if (goesBack && this.isLandmarkInspectorPresented) this.isLandmarkInspectorPresented = false;
  }

  get mapItemsForLandmarks(): MKMapItem[] {
    return [...this.mapItemsByLandmarkId.values()];
  }

  get earnedBadges(): Badge[] {
    return this.landmarks.flatMap(({ badge, badgeProgress }) =>
      badge && badgeProgress?.earned ? [badge] : [],
    );
  }

  loadLandmarks(): void {
    this.landmarks = LandmarkData.exampleData();
    this.landmarksByContinent = byContinent(this.landmarks);
    this.landmarksById = new Map(this.landmarks.map((landmark) => [landmark.id, landmark]));
    this.featuredLandmark = this.landmarksById.get(1016) ?? null;
  }

  isFavorite(landmark: Landmark): boolean {
    return this.favoritesCollection.landmarks.includes(landmark);
  }

  toggleFavorite(landmark: Landmark): void {
    if (this.isFavorite(landmark)) this.removeFavorite(landmark);
    else this.addFavorite(landmark);
  }

  addFavorite(landmark: Landmark): void {
    this.favoritesCollection.landmarks = [...this.favoritesCollection.landmarks, landmark];
  }

  removeFavorite(landmark: Landmark): void {
    this.removeLandmark(landmark, this.favoritesCollection);
  }

  loadCollections(): void {
    const collections = LandmarkCollectionData.exampleData();
    for (const collection of collections)
      collection.landmarks = this.landmarksFor(collection.landmarkIds);
    const favorites = collections.find((collection) => collection.id === 1001);
    if (!favorites) throw new Error("Favorites collection missing from example data.");
    this.favoritesCollection = favorites;
    this.userCollections = collections.filter((collection) => collection !== favorites);
  }

  addUserCollection(): LandmarkCollection {
    const collection = new LandmarkCollection({
      id: Math.max(1001, ...this.userCollections.map((c) => c.id)) + 1,
      name: String({ localized: "New Collection" }),
      description: String({ localized: "Add a description for your collection here…" }),
      landmarkIds: [],
      landmarks: [],
    });
    this.userCollections = [...this.userCollections, collection];
    return collection;
  }

  removeCollection(collection: LandmarkCollection): void {
    this.userCollections = this.userCollections.filter((c) => c.id !== collection.id);
  }

  collectionsContaining(landmark: Landmark): LandmarkCollection[] {
    return this.userCollections.filter((collection) => collection.landmarks.includes(landmark));
  }

  addLandmark(landmark: Landmark, collection: LandmarkCollection): void {
    if (!collection.landmarks.includes(landmark))
      collection.landmarks = [...collection.landmarks, landmark];
  }

  removeLandmark(landmark: Landmark, collection: LandmarkCollection): void {
    collection.landmarks = collection.landmarks.filter((l) => l !== landmark);
  }

  landmarksIn(continent: Continent): Landmark[] {
    const named = (this.landmarksByContinent.get(continent) ?? []).map((landmark) => ({
      landmark,
      name: String({ localized: landmark.name }),
    }));
    return (
      named
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map(({ landmark }) => landmark)
    );
  }

  private landmarksFor(ids: readonly number[]): Landmark[] {
    return ids.flatMap((id) => this.landmarksById.get(id) ?? []);
  }

  /** The map items of the landmarks Maps has a place for. */
  private async fetchMapItems(landmarks: readonly Landmark[]): Promise<Map<number, MKMapItem>> {
    const items = new Map<number, MKMapItem>();
    for (const landmark of landmarks) {
      if (landmark.placeID === undefined) continue;
      const identifier = MKMapItemIdentifier.alloc()
        .initWithIdentifierString(landmark.placeID);
      if (!identifier) continue;
      const item = await mapItem(
        MKMapItemRequest.alloc()
          .initWithMapItemIdentifier(identifier),
      );
      if (item) items.set(landmark.id, item);
    }
    return items;
  }
}

function byContinent(landmarks: readonly Landmark[]): Map<Continent, Landmark[]> {
  const continents = new Map(
    ModelData.orderedContinents.map((continent) => [continent.rawValue, continent]),
  );
  const found = new Map<Continent, Landmark[]>();
  for (const landmark of landmarks) {
    const continent = continents.get(landmark.continent);
    if (continent) found.set(continent, [...(found.get(continent) ?? []), landmark]);
  }
  return found;
}

/** What a request finds, or null if it finds nothing. */
function mapItem(request: MKMapItemRequest): Promise<MKMapItem | null> {
  return new Promise((resolve) => {
    request.getMapItemWithCompletionHandler(resolve);
  });
}
