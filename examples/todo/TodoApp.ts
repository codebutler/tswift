/**
 * A to-do list, with an icon in the menu bar.
 *
 *   bun run examples/todo/TodoApp.ts
 */
import {
  bind,
  Button,
  Color,
  Font,
  ForEach,
  HStack,
  Image,
  launchScenes,
  List,
  Observable,
  Spacer,
  Text,
  TextField,
  View,
  VStack,
  when,
  WindowGroup,
} from "tswift/SwiftUI";
import { NSMenu, NSMenuItem, NSStatusBar } from "tswift/objc/AppKit";
import { objc } from "tswift/objc";

interface Todo {
  readonly id: number;
  readonly text: string;
  readonly done: boolean;
}

export class Todos extends Observable {
  items: readonly Todo[] = [];
  draft = "";
  private nextId = 1;

  get done(): number {
    return this.items.filter((t) => t.done).length;
  }

  add(): void {
    const text = this.draft.trim();
    if (text === "") return;
    this.items = [...this.items, { id: this.nextId++, text, done: false }];
    this.draft = "";
  }

  toggle(id: number): void {
    this.items = this.items.map((t) => (t.id === id ? { ...t, done: !t.done } : t));
  }

  clearDone(): void {
    this.items = this.items.filter((t) => !t.done);
  }
}

class TodoRow extends View {
  constructor(private readonly todo: Todo) {
    super();
  }

  body() {
    const { id, text, done } = this.todo;
    const todos = this.model(Todos);
    return HStack(() => [
      Button(
        {
          action: () => {
            todos.toggle(id);
          },
        },
        () => Image({ systemName: done ? "checkmark.circle.fill" : "circle" }),
      ),
      Text(text)
        .strikethrough(done)
        .foregroundStyle(done ? Color.secondary : Color.primary),
    ]);
  }
}

export class TodoList extends View {
  body() {
    const todos = this.model(Todos);
    return VStack({ spacing: 16 }, () => [
      HStack(() => [
        Text("To do")
          .font(Font.largeTitle)
          .bold(),
        Spacer(),
        Text(`${todos.done} of ${todos.items.length} done`).foregroundStyle(Color.secondary),
      ]),
      HStack(() => [
        TextField("What needs doing?", { text: bind(todos, "draft") }).onSubmit(() => {
          todos.add();
        }),
        Button("Add", () => {
          todos.add();
        }).disabled(todos.draft.trim() === ""),
      ]),
      when(
        todos.items.length === 0,
        () =>
          Text("Nothing to do.")
            .foregroundStyle(Color.secondary)
            .frame({ maxHeight: Infinity }),
        () => List(() => ForEach(todos.items, (todo) => new TodoRow(todo))),
      ),
      Button("Clear completed", () => {
        todos.clearDone();
      }).disabled(todos.done === 0),
    ]).padding(24);
  }
}

if (import.meta.main) {
  const todos = new Todos();
  const app = launchScenes(() =>
    WindowGroup("To do", { id: "main" }, () =>
      new TodoList()
        .environment(todos)
        .frame({ minWidth: 420, minHeight: 400 }),
    ),
  );

  const menu = NSMenu.alloc()
    .init();
  menu.addItem(
    NSMenuItem.alloc()
      .initWithTitle_action_keyEquivalent("Quit", objc.sel("terminate:"), "q"),
  );
  const status = NSStatusBar.systemStatusBar.statusItemWithLength(-1);
  if (status.button) status.button.title = "To do";
  status.menu = menu;

  app.openWindow("main");
  await app.run();
}
