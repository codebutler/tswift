/** The Swift half of TypeScript views: `trampoline/swiftui_adapters.swift`. */
import { nativeLibrary } from "../native-library";
import { dlopen, FFIType } from "bun:ffi";
import { registerCallback } from "../runtime/cross-thread";
import { nativeBytes } from "../runtime/native-bytes";
import { onNativeRelease, releaseHook } from "../runtime/callback-release";
import type { ValueAccess } from "../runtime/held-binding";
import { DlsymHelper } from "../runtime/dlsym-helper";

const { bool, u64 } = FFIType;
const SCHEMA = {
  bs_ui_install: { args: [u64, u64, u64, u64, u64, u64], returns: FFIType.void },
  bs_ui_view_type: { args: [bool, bool], returns: u64 },
  bs_ui_view_init: { args: [u64, u64, bool, bool], returns: FFIType.void },
  bs_ui_frame_return: { args: [u64, u64, u64], returns: bool },
  bs_ui_frame_object: { args: [u64, u64], returns: u64 },
  bs_ui_environment_object: { args: [u64, u64, u64, u64, u64], returns: bool },
  bs_ui_value_type: { args: [u64], returns: u64 },
  bs_ui_value_init: { args: [u64, u64, u64], returns: FFIType.void },
  bs_ui_element_type: { args: [u64], returns: u64 },
  bs_ui_element_init: { args: [u64, u64, u64, u64], returns: FFIType.void },
  bs_ui_preference_type: { args: [u64, u64], returns: u64 },
  bs_ui_object_id: { args: [u64], returns: u64 },
  bs_ui_store_create: { args: [u64], returns: u64 },
  bs_ui_store_release: { args: [u64], returns: FFIType.void },
  bs_ui_store_id: { args: [u64], returns: u64 },
  bs_ui_store_adopt: { args: [u64, u64], returns: FFIType.void },
  bs_ui_store_access: { args: [u64, u64, u64], returns: FFIType.void },
  bs_ui_store_will_set: { args: [u64, u64], returns: FFIType.void },
  bs_ui_state_binding: { args: [u64, u64, u64, u64, u64, u64], returns: bool },
  bs_ui_store_did_set: { args: [u64, u64], returns: FFIType.void },
  bs_ui_scene_install: { args: [u64, u64], returns: u64 },
  bs_ui_scene_open_window: { args: [u64, FFIType.cstring], returns: FFIType.void },
} as const;

type Adapters = ReturnType<typeof dlopen<typeof SCHEMA>>["symbols"];

/** Runs a view's `body`: view, state store, frame, environment, content, its type. */
export type BodyRunner = (...args: [bigint, bigint, bigint, bigint, bigint, bigint]) => void;

/** Whether the views with these ids say the same thing. */
export type ViewComparer = (a: bigint, b: bigint) => boolean;

const values = new Map<bigint, ValueAccess>();

/** An id Swift can reach a value by, until it lets go of it. */
export function valueId(access: ValueAccess): bigint {
  const id = onNativeRelease(() => values.delete(id));
  values.set(id, access);
  return id;
}

/** Writes to `out` a preference's default, or what the values at two addresses
 *  make together. */
export type PreferenceReducer = (value: bigint, next: bigint, out: bigint) => void;

/** Preference keys by the Swift type of each. One lasts as long as its type
 *  does, which is for good. */
export const preferences = new Map<bigint, PreferenceReducer>();

let runBody: BodyRunner | null = null;
let sameView: ViewComparer | null = null;
let loaded: Adapters | null = null;

/** Say what runs and compares views. `view.ts` does, before there can be one. */
export function setViewRunner(runner: BodyRunner, comparer: ViewComparer): void {
  runBody = runner;
  sameView = comparer;
}

export function adapters(): Adapters {
  if (loaded) return loaded;
  const { symbols } = dlopen(nativeLibrary("libswiftui_adapters.dylib"), SCHEMA);
  const dl = new DlsymHelper();
  symbols.bs_ui_install(
    dl.resolveOrThrow(dl.open(nativeLibrary("libtrampoline.dylib")), "xthread_invoke"),
    registerCallback((view, state, frame, environment, content, type) => {
      if (!runBody) throw new Error("a view's body was asked for before any view exists");
      runBody(view, state, frame, environment, content, type);
    }),
    registerCallback((a, b, result) => {
      nativeBytes(result, 1)[0] = sameView?.(a, b) ? 1 : 0;
    }),
    registerCallback((id, address, writes, done) => {
      const access = values.get(id);
      if (!access) throw new Error(`no TypeScript value has id ${id}`);
      if (writes) access.assign(address);
      else access.initialize(address);
      nativeBytes(done, 1)[0] = 1;
    }),
    registerCallback((type, value, next, out, done) => {
      const reduce = preferences.get(type);
      if (!reduce) throw new Error("no TypeScript preference key has this type");
      reduce(value, next, out);
      nativeBytes(done, 1)[0] = 1;
    }),
    releaseHook(),
  );
  loaded = symbols;
  return symbols;
}
