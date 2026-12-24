import { crossImportOverlays, swiftInterface } from "./sdk";

/** The frameworks there are TypeScript APIs for. */
const FRAMEWORKS: readonly string[] = [
  "Swift",
  "_Concurrency",
  "SwiftUI",
  "SwiftUICore",
  "Foundation",
  "CoreGraphics",
  "CoreTransferable",
  "DeveloperToolsSupport",
  "Symbols",
  "Charts",
  "Combine",
  "CoreML",
  "CryptoKit",
  "FoundationModels",
  "MapKit",
  "PhotosUI",
  "StoreKit",
  "UniformTypeIdentifiers",
];

/** The module Swift adds when a program imports both a framework and SwiftUI. */
export function swiftUIOverlay(framework: string): string[] {
  return crossImportOverlays(framework).filter((overlay) => overlay === `_${framework}_SwiftUI`);
}

/** The modules `generated/api/` is made from: each framework, and what it adds
 *  to SwiftUI. */
export const API_FRAMEWORKS: readonly string[] = FRAMEWORKS.flatMap((f) => [
  f,
  ...swiftUIOverlay(f),
]);

/** A module's own interface. */
export function interfaceOf(module: string): string {
  const path = swiftInterface(module);
  if (path === null) throw new Error(`the SDK has no interface of ${module}`);
  return path;
}
