/**
 * How a value of a type is passed: in registers, or by address.
 *
 * A property of the type's lowering, from `lib/SIL/IR/TypeLowering.cpp` and
 * `lib/AST/Decl.cpp` (`isFormallyResilient`):
 *
 * - a type whose layout may change goes by address, even to its own module's
 *   functions, whose signatures are lowered for the least anyone may know;
 * - a struct does if one of its fields does, and an enum if a payload does that
 *   is not `indirect`;
 * - a class, a function, a metatype and a type imported from C do not;
 * - a type parameter does, and so does `any P`, unless only classes can be
 *   one. `any Error` is a box, which is a reference;
 * - a `weak` reference does.
 */
import { attribute, type Declarations, type Nominal } from "./declarations";
import { UnsupportedType, type SwiftType } from "./swift-type";

/** Whether a type parameter can only be a class. */
export type ClassBound = (type: SwiftType) => boolean;

export class Passing {
  private readonly known = new Map<string, boolean>();

  constructor(private readonly declarations: Declarations) {}

  byAddress(type: SwiftType, classBound: ClassBound = () => false): boolean {
    switch (type.k) {
      case "function":
      case "metatype":
        return false;
      case "inout":
      case "opaque":
      case "self":
        return true;
      case "param":
        return !classBound(type);
      case "member":
        // Of a type that is known, so it should have been one too.
        if (type.base.k === "nominal")
          throw new UnsupportedType(`cannot tell what the ${type.name} of a ${type.base.name} is`);
        return !classBound(type);
      case "tuple":
        return type.elements.some((e) => this.byAddress(e, classBound));
      case "existential":
        return (
          type.superclass === undefined &&
          !(type.protocols.length === 1 && type.protocols[0] === "Swift.Error") &&
          !type.protocols.some((p) => this.declarations.isClassBound(p))
        );
      case "nominal":
        return this.nominal(type, classBound);
    }
  }

  private nominal(type: SwiftType & { k: "nominal" }, classBound: ClassBound): boolean {
    // `Builtin.UnsafeValueBuffer` is the only builtin that does.
    if (type.name.startsWith("Builtin.")) return type.name === "Builtin.UnsafeValueBuffer";
    const found = this.declarations.nominal(type.name);
    if (!found) {
      if (this.declarations.importedKind(type.name) !== undefined) return false;
      throw new UnsupportedType(`cannot tell how a ${type.name} is passed`);
    }
    if (found.kind === "class") return false;
    if (found.kind === "protocol") return !this.declarations.isClassBound(found.name);
    if (found.node.resilient) return true;
    if (!type.args) return this.whole(found, []);
    // Its parameters are those of the types it is in, then its own.
    return this.layout(found, type.args, classBound);
  }

  private whole(found: Nominal, args: readonly SwiftType[]): boolean {
    const before = this.known.get(found.name);
    if (before !== undefined) return before;
    // A type that holds itself does so through a reference.
    this.known.set(found.name, false);
    const answer = this.layout(found, args, () => false);
    this.known.set(found.name, answer);
    return answer;
  }

  private layout(found: Nominal, args: readonly SwiftType[], classBound: ClassBound): boolean {
    const fill = (type: SwiftType): SwiftType => this.declarations.applied(type, found, args);
    if (attribute(found.node, "raw_layout_attr")) return true;
    if (found.kind === "struct")
      return (
        this.declarations
          .fields(found)
          .some((f) => f.isWeak || this.byAddress(fill(f.type), classBound))
      );
    if (attribute(found.node, "indirect_attr")) return false;
    return (found.node.members ?? []).some(
      (m) =>
        m._kind === "enum_element_decl" &&
        !attribute(m, "indirect_attr") &&
        (m.params?.params ?? []).some((p) =>
          this.byAddress(fill(this.declarations.type(p.interface_type!)), classBound),
        ),
    );
  }
}
