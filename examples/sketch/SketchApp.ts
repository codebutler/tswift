/**
 * A drawing pad in AppKit, without SwiftUI: a view that draws itself, a toolbar,
 * a menu bar, undo, printing and saving as PDF.
 *
 *   bun run examples/sketch/SketchApp.ts
 */
import { launchApp } from "tswift";
import { objc } from "tswift/objc";
import {
  makeNSToolbarDelegate,
  makeNSWindowDelegate,
  NSApplication,
  NSMenu,
  NSMenuItem,
  NSSavePanel,
  NSToolbar,
  NSToolbarItem,
  type NSView,
  NSWindow,
} from "tswift/objc/AppKit";
import { NSMutableArray } from "tswift/objc/Foundation";
import { Canvas } from "@examples/sketch/Canvas";
import { ColorWell, PushButton, WidthSlider } from "@examples/sketch/controls";

/** NSWindowStyleMask: titled, closable, miniaturizable and resizable. */
const STYLE = 1n | 2n | 4n | 8n;
const BUFFERED = 2n; // NSBackingStoreBuffered
const OK = 1n; // NSModalResponseOK

export function sketchWindow(): NSWindow {
  const canvas = new Canvas();
  const window = NSWindow.alloc()
    .initWithContentRect_styleMask_backing_defer([0, 0, 720, 480], STYLE, BUFFERED, false);
  window.isReleasedWhenClosed = false;
  window.title = "Sketch";
  window.contentView = canvas;
  window.toolbar = toolbar({
    Color: new ColorWell(canvas.color, (color) => {
      canvas.color = color;
    }),
    Width: new WidthSlider(1, 40, canvas.lineWidth, (width) => {
      canvas.lineWidth = width;
    }),
    Clear: new PushButton("Clear", () => {
      canvas.clear();
    }),
    Save: new PushButton("Save…", () => {
      save(canvas, window);
    }),
  });
  window.center();
  return window;
}

/** A toolbar asks its delegate for the items, which here is made of functions. */
function toolbar(controls: Readonly<Record<string, NSView>>): NSToolbar {
  const names = new NSMutableArray();
  for (const name of Object.keys(controls)) names.addObject(name);

  const bar = NSToolbar.alloc()
    .initWithIdentifier("sketch");
  bar.displayMode = 2n; // NSToolbarDisplayModeIconOnly
  bar.delegate = makeNSToolbarDelegate({
    toolbarDefaultItemIdentifiers: () => names,
    toolbarAllowedItemIdentifiers: () => names,
    toolbar_itemForItemIdentifier_willBeInsertedIntoToolbar(_toolbar, identifier) {
      const name = identifier.UTF8String;
      const item = NSToolbarItem.alloc()
        .initWithItemIdentifier(name);
      item.label = name;
      item.view = controls[name]!;
      return item;
    },
  });
  return bar;
}

/** Ask where, in a sheet. What the sheet calls when it is done is a function. */
function save(canvas: Canvas, window: NSWindow): void {
  const panel = NSSavePanel.savePanel();
  panel.nameFieldStringValue = "Sketch.pdf";
  panel.beginSheetModalForWindow_completionHandler(window, (response) => {
    if (response === OK && panel.URL)
      canvas
        .pdf()
        .writeToURL_atomically(panel.URL, true);
  });
}

/** What is chosen goes to the first object that knows it: `undo:` to the window,
 *  `print:` to the canvas, `terminate:` to the application. */
function menuBar(): NSMenu {
  const bar = NSMenu.alloc()
    .init();
  const add = (title: string, items: readonly (readonly [string, string, string])[]): void => {
    const menu = NSMenu.alloc()
      .initWithTitle(title);
    for (const [name, action, key] of items)
      menu.addItemWithTitle_action_keyEquivalent(name, objc.sel(action), key);
    const item = NSMenuItem.alloc()
      .init();
    item.submenu = menu;
    bar.addItem(item);
  };
  add("Sketch", [["Quit Sketch", "terminate:", "q"]]);
  add("File", [
    ["Close", "performClose:", "w"],
    ["Print…", "print:", "p"],
  ]);
  add("Edit", [
    ["Undo", "undo:", "z"],
    ["Redo", "redo:", "Z"],
  ]);
  return bar;
}

if (import.meta.main) {
  const app = launchApp();
  const { sharedApplication } = NSApplication;
  sharedApplication.mainMenu = menuBar();
  const window = sketchWindow();
  window.delegate = makeNSWindowDelegate({
    windowWillClose: () => {
      sharedApplication.terminate(null);
    },
  });
  window.makeKeyAndOrderFront(null);
  await app.run();
}
