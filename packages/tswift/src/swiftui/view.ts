/**
 * SwiftUI views and models written in TypeScript.
 *
 *   class Counter extends View {
 *     count = this.state(0);
 *     body() {
 *       return Button(`${this.count.value}`, { action: () => { this.count.value += 1; } });
 *     }
 *   }
 *
 * SwiftUI runs `body` when it needs it, and again when something it read
 * changes. The Swift types behind this are in `trampoline/swiftui_adapters.swift`.
 *
 * A `View` object is a description, as a Swift view struct is: a parent's
 * `body` makes a new one every time. What persists is its state, which
 * SwiftUI keeps for as long as the view stays in the same place.
 */
import { onNativeRelease } from "../runtime/callback-release";
import { scopedPins } from "../runtime/view-pins";
import { SwiftValue, type SwiftValueHolder, toSwiftValue } from "../value";
import { sharedRuntime, viewPins } from "../runtime/shared";
import type * as SwiftUI from "../../generated/api/SwiftUI";
import { adapters, setViewRunner, valueId } from "./adapters";
import {
  extensions,
  member,
  owned,
  same,
  sameFields,
  swift,
  typeObject,
  valueObject,
} from "./swift";
import type { Bound, Metatype } from "./types";
import { HeldBinding, type ValueAccess } from "../runtime/held-binding";

// ── Observation ────────────────────────────────────────────────────

/** The body running now, so a read is charged to it. 0 outside a body. */
let currentFrame = 0n;

const keyIds = new Map<PropertyKey, bigint>();
function keyId(key: PropertyKey): bigint {
  let id = keyIds.get(key);
  if (id === undefined) keyIds.set(key, (id = BigInt(keyIds.size + 1)));
  return id;
}

function read(store: bigint, key: bigint): void {
  adapters().bs_ui_store_access(store, key, currentFrame);
}

/** Tell SwiftUI about a change. Assigning an equal value is not one, as in the
 *  setters `@Observable` writes (ObservableMacro.swift, shouldNotifyObservers). */
function write(store: bigint, key: bigint, assign: () => void): void {
  adapters().bs_ui_store_will_set(store, key);
  assign();
  adapters().bs_ui_store_did_set(store, key);
}

const storeOf = new WeakMap<object, bigint>();
const modelById = new Map<bigint, WeakRef<object>>();
const modelStores = new FinalizationRegistry<bigint>((store) =>
  adapters().bs_ui_store_release(store),
);

/**
 * A model SwiftUI can observe: `@Observable class` in Swift.
 *
 * Assigning a property re-runs the bodies that read it. Properties hold any
 * value. As with Swift's arrays and structs, a change counts when something
 * different is assigned, so write `model.items = [...model.items, item]`, not
 * `push`.
 */
export abstract class Observable {
  constructor() {
    const id = onNativeRelease(() => modelById.delete(id));
    const store = adapters().bs_ui_store_create(id) as bigint;
    const isField = (target: object, key: PropertyKey): boolean => {
      const own = Reflect.getOwnPropertyDescriptor(target, key);
      return own !== undefined && "value" in own;
    };
    const proxy = new Proxy(this, {
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (!isField(target, key)) return value;
        read(store, keyId(key));
        return owned(value, (apply) => write(store, keyId(key), apply));
      },
      set(target, key, value, receiver) {
        if (!isField(target, key)) return Reflect.set(target, key, value, receiver);
        // Define on the target itself: Reflect.set would come back through
        // `defineProperty` on the proxy.
        const assign = (): void => {
          Reflect.set(target, key, value);
        };
        if (same(Reflect.get(target, key), value)) assign();
        else write(store, keyId(key), assign);
        return true;
      },
    });
    storeOf.set(proxy, store);
    modelById.set(id, new WeakRef(proxy));
    modelStores.register(proxy, store);
    return proxy;
  }
}

/** The model class SwiftUI's environment is asked for. */
export type ModelClass<T extends Observable> = abstract new (...args: never[]) => T;

const classIds = new WeakMap<object, bigint>();
let nextClassId = 1n;
function classId(cls: object): bigint {
  let id = classIds.get(cls);
  if (id === undefined) classIds.set(cls, (id = nextClassId++));
  return id;
}

/** Two-way access to a value: Swift's `Binding`. */
export type Binding<T> = Bound<T>;

/** A binding to a property of a model: `$model.key` in Swift. `type` is what
 *  the property holds, needed only while it may be null. */
export function bind<T extends Observable, K extends keyof T>(
  model: T,
  key: K,
  type?: Metatype<NonNullable<T[K]>>,
): Binding<T[K]> {
  return {
    type,
    get value() {
      return model[key];
    },
    set value(v) {
      model[key] = v;
    },
  };
}

/** Per-view storage SwiftUI keeps: Swift's `@State`. */
export class State<T> extends HeldBinding<T> implements Binding<T> {
  readonly #view: Component;
  readonly #index: number;
  readonly #initial: () => T;

  constructor(
    view: Component,
    index: number,
    initial: () => T,
    readonly type?: Metatype<unknown>,
  ) {
    super();
    this.#view = view;
    this.#index = index;
    this.#initial = initial;
  }

  #values(): { store: bigint; values: unknown[] } {
    const storage = storageOf(this.#view);
    if (!(this.#index in storage.values)) storage.values[this.#index] = this.#initial();
    return storage;
  }

  get value(): T {
    const { store, values } = this.#values();
    read(store, BigInt(this.#index));
    return owned(values[this.#index], (apply) => write(store, BigInt(this.#index), apply)) as T;
  }

  set value(next: T) {
    const { store, values } = this.#values();
    const assign = (): void => {
      values[this.#index] = next;
    };
    if (same(values[this.#index], next)) assign();
    else write(store, BigInt(this.#index), assign);
  }

  /** @internal */
  get held(): T {
    return this.#values().values[this.#index] as T;
  }

  /** @internal */
  project(access: ValueAccess, first: bigint, type: bigint, out: bigint): void {
    if (
      !adapters().bs_ui_state_binding(
        this.#values().store,
        BigInt(this.#index),
        valueId(access),
        first,
        type,
        out,
      )
    ) {
      throw new Error("a binding to state cannot be made before the view's body runs");
    }
  }

  /** @internal Whether two bindings lead to the same storage. */
  static same(a: State<unknown>, b: State<unknown>): boolean {
    const store = storages.get(a.#view)?.store;
    return a.#index === b.#index && store !== undefined && store === storages.get(b.#view)?.store;
  }

  /** @internal */
  belongsTo(view: Component): boolean {
    return this.#view === view;
  }
}

// ── Bodies ─────────────────────────────────────────────────────────

interface Storage {
  readonly store: bigint;
  readonly values: unknown[];
  environment: ReadonlyMap<string, unknown>;
}

/** State values by adopted store, until SwiftUI drops the store. */
const stateValues = new Map<bigint, unknown[]>();
/** Which state a view object is showing. Set each time its body runs. As a
 *  Swift view does, the object keeps its state alive: an `onDisappear` that
 *  changes it runs when SwiftUI has already let go. */
const storages = new WeakMap<Component, Storage>();
const heldStores = new FinalizationRegistry<bigint>((store) =>
  adapters().bs_ui_store_release(store),
);
/** Views and modifiers Swift still holds, by handle id. */
const components = new Map<bigint, Component>();

function storageOf(view: Component): Storage {
  const storage = storages.get(view);
  if (storage === undefined) {
    throw new Error(
      `${view.constructor.name}: state is only available once the view is on screen ` +
        "(inside body, or in something body created)",
    );
  }
  return storage;
}

/** How many views Swift still holds. For tests. */
export function liveViewCount(): number {
  return components.size;
}

const copied = (address: bigint, metadata: bigint): SwiftValue =>
  SwiftValue.copying(address, metadata, sharedRuntime());

const hidesFields = new WeakMap<object, boolean>();
/** Whether a view's class has `#private` fields, which only it can read. Its
 *  source is the one place they show; a `#` that is something else only costs
 *  running the body again. */
function hasPrivateFields(view: Component): boolean {
  const cls = view.constructor;
  let hides = hidesFields.get(cls);
  if (hides === undefined) {
    hides = false;
    for (
      let c: unknown = cls;
      typeof c === "function" && c !== View && c !== ViewModifier;
      c = Object.getPrototypeOf(c)
    ) {
      hides ||= Function.prototype.toString
        .call(c)
        .includes("#");
    }
    hidesFields.set(cls, hides);
  }
  return hides;
}

/** Whether two views, or modifiers, are the same description, as Swift finds
 *  by comparing the fields of a struct. State is not part of it. */
function sameComponent(a: Component, b: Component): boolean {
  if (a === b) return true;
  if (a.constructor !== b.constructor || hasPrivateFields(a)) return false;
  return sameFields(a, b, (x, y) => {
    if (x instanceof State && y instanceof State)
      return (x.belongsTo(a) && y.belongsTo(b)) || State.same(x, y);
    if (x instanceof EnvironmentReader && y instanceof EnvironmentReader) return x.name === y.name;
    if (x instanceof Component && y instanceof Component) return sameComponent(x, y);
    return same(x, y);
  });
}

setViewRunner(
  (id, state, frame, environment, content, contentType) => {
    const view = components.get(id);
    if (view === undefined) throw new Error(`no TypeScript view has id ${id}`);
    const n = adapters();

    let stateId = n.bs_ui_store_id(state) as bigint;
    if (stateId === 0n) {
      stateId = onNativeRelease(() => stateValues.delete(stateId));
      n.bs_ui_store_adopt(state, stateId);
      stateValues.set(stateId, []);
    }
    let storage = storages.get(view);
    if (storage?.store !== state) {
      storage = { store: state, values: stateValues.get(stateId)!, environment: new Map() };
      sharedRuntime().retain(state);
      heldStores.register(storage, state);
      storages.set(view, storage);
    }

    const outer = currentFrame;
    currentFrame = frame;
    try {
      scopedPins(() => {
        if (environment !== 0n)
          storage.environment = view.readEnvironment(
            valueObject(copied(environment, environmentValuesType())),
          );
        const result = toSwiftValue(
          view.evaluate(content === 0n ? null : valueObject(copied(content, contentType))),
        );
        if (!n.bs_ui_frame_return(frame, result.ptr, result.metadata)) {
          throw new Error(
            `${view.constructor.name}.body returned ${result.typeName}, which is not a View`,
          );
        }
      });
    } finally {
      currentFrame = outer;
    }
  },
  (a, b) => {
    const [x, y] = [components.get(a), components.get(b)];
    return x !== undefined && y !== undefined && sameComponent(x, y);
  },
);

const environmentValuesType = (): bigint => swift.types.nominal("SwiftUI.EnvironmentValues", []);

/**
 * Answers names a view does not have with the SwiftUI modifier of that name.
 *
 * A base class rather than part of `View`: a constructor that returns a proxy
 * makes that proxy `this` for the classes below it, so their private fields
 * live on the proxy and work through it.
 */
abstract class Modifiable {
  /** @internal */
  protected get isModifier(): boolean {
    return false;
  }
  abstract get _swiftValue(): SwiftValue;

  constructor() {
    return new Proxy(this, {
      get(target, key, receiver: Modifiable) {
        if (key in target || typeof key !== "string") return Reflect.get(target, key, receiver);
        return member(receiver._swiftValue, key);
      },
    });
  }
}

/** A value a view declares from SwiftUI's environment. */
class EnvironmentReader<T> {
  readonly #view: Component;
  constructor(
    view: Component,
    readonly name: string,
  ) {
    this.#view = view;
  }

  get value(): T {
    return storageOf(this.#view).environment.get(this.name) as T;
  }
}

/** What views and modifiers share: state, models and the environment. */
abstract class Component extends Modifiable {
  #states = 0;
  readonly #environment: string[] = [];
  #value: WeakRef<SwiftValue> | null = null;

  /** @internal */
  abstract evaluate(content: SwiftValueHolder | null): SwiftValue | SwiftValueHolder;
  /** Declare state: `count = this.state(0)`. A function makes the first value
   *  when it is needed: `model = this.state(() => new Model())`. `type` says
   *  what it holds, for a binding to state that is null at first. */
  state<T>(initial: T | (() => T), type?: Metatype<NonNullable<T>>): State<T> {
    return new State(
      this,
      this.#states++,
      typeof initial === "function" ? (initial as () => T) : () => initial,
      type,
    );
  }

  /** Declare a namespace for matched geometry and glass effects: Swift's
   *  `@Namespace`. Reading one that is new gives it an id of its own. */
  namespace(): { readonly value: SwiftUI.Namespace$ID } {
    return this.state(
      () => typeObject<typeof SwiftUI.Namespace>("SwiftUI.Namespace")().wrappedValue,
    );
  }

  /** The nearest model of this class put there by `.environment(model)`. */
  model<T extends Observable>(cls: ModelClass<T>): T {
    if (currentFrame === 0n) throw new Error("model() is only available inside body");
    const id = adapters().bs_ui_frame_object(currentFrame, classId(cls)) as bigint;
    const model = modelById
      .get(id)
      ?.deref();
    if (model === undefined) {
      throw new Error(`No ${cls.name} in the environment. Add one with .environment(model).`);
    }
    return model as T;
  }

  /** Declare a value read from SwiftUI's environment:
   *  `isSearching = this.environmentValue("isSearching")`. */
  environmentValue<T>(name: string): { readonly value: T } {
    this.#environment.push(name);
    return new EnvironmentReader<T>(this, name);
  }

  /** @internal Every value declared, whether or not the body uses it: SwiftUI
   *  runs the body again for a change to the values read here, as it does for
   *  one to a declared `@Environment`. */
  readEnvironment(values: SwiftValueHolder): ReadonlyMap<string, unknown> {
    return new Map(
      this.#environment.map((name) => [
        name,
        (values as SwiftValueHolder & Record<string, unknown>)[name],
      ]),
    );
  }

  /** The Swift value standing for this view. Held weakly: it holds us. */
  get _swiftValue(): SwiftValue {
    const cached = this.#value?.deref();
    if (cached !== undefined && !cached.isDestroyed) return cached;
    const n = adapters();
    const metadata = n.bs_ui_view_type(this.isModifier, this.#environment.length > 0) as bigint;
    const id = onNativeRelease(() => components.delete(id));
    components.set(id, this);
    const value = SwiftValue.initialized(metadata, sharedRuntime(), (address) => {
      n.bs_ui_view_init(address, id, this.isModifier, this.#environment.length > 0);
    });
    this.#value = new WeakRef(value);
    viewPins.add(value);
    return value;
  }
}

// `.environment(model)`: a TypeScript model is not an object Swift knows.
extensions.set("environment", (self, args, original) => {
  const model = args[0];
  const store =
    args.length === 1 && typeof model === "object" && model !== null
      ? storeOf.get(model)
      : undefined;
  if (store === undefined || !(model instanceof Observable)) {
    if (!original) throw new TypeError(`${swift.types.name(self.metadata)} has no environment`);
    return original();
  }
  const metadata = swift.types.nominal("SwiftUI.AnyView", []);
  const value = SwiftValue.initialized(metadata, sharedRuntime(), (address) => {
    if (
      !adapters().bs_ui_environment_object(
        address,
        self.ptr,
        self.metadata,
        classId(model.constructor),
        store,
      )
    ) {
      throw new TypeError(`${self.typeName} is not a View`);
    }
  });
  viewPins.add(value);
  viewPins.add(model);
  return valueObject(value);
});

const ViewBase = Component as unknown as abstract new () => Component & SwiftUI.View; // the proxy supplies the modifiers
const ViewModifierBase = Component as unknown as abstract new () => Component &
  SwiftUI.ViewModifier; // and these

/** `value instanceof cls`, where `base` stands for all that conform to a protocol. */
function isOne(cls: object, base: object, protocol: string, value: unknown): boolean {
  if (cls === base) return value instanceof typeObject<abstract new () => object>(protocol);
  return Function.prototype[Symbol.hasInstance].call(cls, value) as boolean;
}

/** A SwiftUI view. Every SwiftUI modifier is available on it. */
export abstract class View extends ViewBase {
  /** Any view is one, and of a class that extends this its own objects. */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return isOne(this, View, "SwiftUI.View", value);
  }

  abstract body(): SwiftValue | SwiftValueHolder;

  evaluate(): SwiftValue | SwiftValueHolder {
    return this.body();
  }
}

/** A modifier with state or a place in the environment of its own, applied
 *  with `view.modifier(new Mine())`: Swift's `ViewModifier`. */
export abstract class ViewModifier extends ViewModifierBase {
  static override [Symbol.hasInstance](value: unknown): boolean {
    return isOne(this, ViewModifier, "SwiftUI.ViewModifier", value);
  }

  protected override get isModifier(): boolean {
    return true;
  }

  abstract body(content: SwiftUI.View): SwiftValue | SwiftValueHolder;

  evaluate(content: SwiftValueHolder | null): SwiftValue | SwiftValueHolder {
    return this.body(content as SwiftUI.View);
  }
}
