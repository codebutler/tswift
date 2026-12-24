/**
 * Integration tests for the ObjC codegen MapKit wrappers.
 *
 * These tests exercise the generated wrappers in generated/objc/MapKit/,
 * which are produced by:
 *   bun run packages/tswift/src/objc/fw-codegen-cli.ts MapKit
 *
 * Key ABI facts verified here:
 *   - MKMapView.alloc() returns a non-null ObjC object pointer
 *   - MKPointAnnotation HFA getter/setter round-trip: CLLocationCoordinate2D
 *     (two doubles) is returned in d0+d1, written to a 16-byte output buffer
 *     via swift_call_indirect_return; setter expands the struct to separate
 *     f64 FFI slots so bun:ffi routes them to d0/d1 independently
 *   - MKMapItem.initWithPlacemark: builds an MKMapItem from an MKPlacemark
 *     and verifies the item has a non-null placemark pointer back
 */
import { describe, test, expect } from "bun:test";

const isMac = process.platform === "darwin";

describe.skipIf(!isMac)("MapKit ObjC codegen wrappers", () => {
  test("MKMapView.alloc() returns a non-null ObjC object", async () => {
    const { MKMapView } = await import("tswift/objc/MapKit/MKMapView");
    const mapView = MKMapView.alloc();
    expect(mapView._ptr).not.toBe(0n);
  });

  test("MKPointAnnotation HFA coordinate round-trip (setter + getter)", async () => {
    const { MKPointAnnotation } = await import("tswift/objc/MapKit/MKPointAnnotation");

    const annotation = MKPointAnnotation.alloc();
    expect(annotation._ptr).not.toBe(0n);

    // HFA setter: [lat, lon] expands to two separate f64 args (d0, d1 via AAPCS64).
    const lat = 37.7749;
    const lon = -122.4194;
    annotation.coordinate = [lat, lon];

    // HFA getter: CLLocationCoordinate2D returned via x8 buffer (swift_call_indirect_return).
    const coord = annotation.coordinate;
    expect(coord.lat).toBeCloseTo(lat, 6);
    expect(coord.lon).toBeCloseTo(lon, 6);
  });

  test("MKPointAnnotation.initWithCoordinate returns non-null wrapped object", async () => {
    const { MKPointAnnotation } = await import("tswift/objc/MapKit/MKPointAnnotation");

    const annotation = MKPointAnnotation.alloc();
    const initialized = annotation.initWithCoordinate([48.8566, 2.3522]);
    expect(initialized._ptr).not.toBe(0n);
  });

  test("MKMapItem from MKPlacemark has non-null pointer and non-null placemark back-ref", async () => {
    const { MKPlacemark } = await import("tswift/objc/MapKit/MKPlacemark");
    const { MKMapItem } = await import("tswift/objc/MapKit/MKMapItem");

    // Build an MKPlacemark via initWithCoordinate: (HFA arg path).
    const placemarkAlloc = MKPlacemark.alloc();
    const placemark = placemarkAlloc.initWithCoordinate([51.5074, -0.1278]);
    expect(placemark._ptr).not.toBe(0n);

    // Build an MKMapItem from the placemark (single-object-arg path via _msgObj).
    const itemAlloc = MKMapItem.alloc();
    const item = itemAlloc.initWithPlacemark(placemark);
    expect(item._ptr).not.toBe(0n);

    const retrievedPlacemark = item.placemark;
    expect(retrievedPlacemark._ptr).not.toBe(0n);
  });
});
