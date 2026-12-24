import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { TodoList, Todos } from "@examples/todo/TodoApp";
import { mounted, type Mounted } from "../helpers/mounted";

describe("the to-do example", () => {
  let errors: Mock<typeof console.error>;
  let todos: Todos;
  let shown: Mounted;
  beforeEach(() => {
    errors = spyOn(console, "error");
    todos = new Todos();
    shown = mounted(
      new TodoList()
        .environment(todos)
        .frame({ width: 400, height: 400 }),
    );
  });
  afterEach(() => {
    shown.close();
    expect(errors.mock.calls).toEqual([]);
    errors.mockRestore();
  });

  /** Whether `change` changes what is on screen. */
  const redraws = (change: () => void): boolean => {
    const before = shown.drawn();
    change();
    return !Buffer.from(before)
      .equals(shown.drawn());
  };

  test("adding, finishing and clearing each show", () => {
    expect(
      redraws(() => {
        todos.draft = "Write a test";
      }),
    ).toBe(true);
    expect(
      redraws(() => {
        todos.add();
      }),
    ).toBe(true);
    expect(todos).toMatchObject({ draft: "", items: [{ text: "Write a test", done: false }] });
    expect(
      redraws(() => {
        todos.toggle(todos.items[0]!.id);
      }),
    ).toBe(true);
    expect(todos.done).toBe(1);
    expect(
      redraws(() => {
        todos.clearDone();
      }),
    ).toBe(true);
    expect(todos.items).toEqual([]);
  });

  test("a blank draft adds nothing", () => {
    todos.draft = "  ";
    todos.add();
    expect(todos.items).toEqual([]);
  });
});
