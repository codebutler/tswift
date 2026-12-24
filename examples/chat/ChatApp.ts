/**
 * A chat with a language model that runs on this Mac: Apple's, or one in
 * Ollama (https://ollama.com). Nothing that is said leaves it.
 *
 *   bun run examples/chat/ChatApp.ts [folder to keep the conversations in]
 */
import { homedir } from "node:os";
import { join } from "node:path";
import {
  Button,
  CommandGroup,
  CommandGroupPlacement,
  launchScenes,
  WindowGroup,
} from "tswift/SwiftUI";
import { AppleModel } from "@examples/chat/Model/AppleModel";
import { Chats } from "@examples/chat/Model/Chats";
import { Ollama } from "@examples/chat/Model/Ollama";
import { Store } from "@examples/chat/Model/Store";
import { RootView } from "@examples/chat/Views/RootView";

const folder = process.argv[2] ?? join(homedir(), "Library/Application Support/tswift Chat");
const chats = new Chats(new Store(folder), [new AppleModel(), new Ollama()]);
process.on("exit", () => {
  chats.close();
});
void chats.refresh();

const app = launchScenes(() =>
  WindowGroup("Chat", { id: "main" }, () =>
    new RootView()
      .environment(chats)
      .frame({ minWidth: 620, minHeight: 420 }),
  )
    .defaultSize({ width: 980, height: 700 })
    .commands(() =>
      CommandGroup({ replacing: CommandGroupPlacement.newItem }, () =>
        Button("New Chat", () => {
          chats.startNew();
        }).keyboardShortcut("n"),
      ),
    ),
);
app.openWindow("main");
await app.run();
