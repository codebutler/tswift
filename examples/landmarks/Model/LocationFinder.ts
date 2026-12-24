/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A class the app uses to find the current location.
*/

import type { CLLocation } from "tswift/objc/CoreLocation/CLLocation";
import { CLLocationManager } from "tswift/objc/CoreLocation/CLLocationManager";
import { makeCLLocationManagerDelegate } from "tswift/objc/CoreLocation/protocols/CLLocationManagerDelegate";
import { Observable } from "tswift/SwiftUI";

/** `kCLLocationAccuracyKilometer`, in meters. */
const accuracyKilometer = 1000;

/** `CLAuthorizationStatus`. */
const Status = { notDetermined: 0, authorizedAlways: 3 } as const;

export class LocationFinder extends Observable {
  currentLocation: CLLocation | null = null;

  readonly #manager = CLLocationManager.alloc()
    .init();
  /** The manager does not keep its delegate, so this does. */
  readonly #delegate = makeCLLocationManagerDelegate({
    locationManagerDidChangeAuthorization: () => this.#authorizationChanged(),
    locationManager_didUpdateLocations: (_manager, locations) => {
      console.log("Found a location.");
      this.currentLocation = locations.lastObject;
    },
    locationManager_didFailWithError: (_manager, error) => {
      console.log(
        `Received an error while trying to find a location: ${error.localizedDescription.UTF8String}.`,
      );
      this.#manager.stopUpdatingLocation();
    },
  });

  constructor() {
    super();
    this.#manager.desiredAccuracy = accuracyKilometer;
    this.#manager.delegate = this.#delegate;
  }

  #authorizationChanged(): void {
    switch (this.#manager.authorizationStatus) {
      case Status.authorizedAlways:
        this.#manager.requestLocation();
        break;
      case Status.notDetermined:
        this.#manager.requestWhenInUseAuthorization();
        break;
      default:
        this.#manager.stopUpdatingLocation();
    }
  }
}
