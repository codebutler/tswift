import { NSPasteboard } from "tswift/objc/AppKit/NSPasteboard";

/** Put text on the clipboard. */
export function copy(text: string): void {
  const board = NSPasteboard.generalPasteboard;
  board.clearContents();
  board.setString_forType(text, "public.utf8-plain-text");
}
