/* What Objective-C headers declare, by Apple's own Clang.
 *
 *   declarations <file.m> <clang arguments...>
 *
 * prints a line of JSON for each thing that `file.m`, or a header it includes,
 * declares:
 *
 *   {"class":C,"superclass":S,"inherits":[T…],"header":H}   also "protocol":P
 *   {"owner":C,"parameter":N}      a parameter of a generic class
 *   {"owner":C,"conforms":P,"header":H}
 *   {"owner":C,"method":M,"optional":B,"header":H,"types":[T…]}
 *                                 and of a protocol, "encoding" as the runtime's
 *   {"owner":C,"getter":M,"setter":S,"header":H}            a property
 *   {"includes":H,"header":H}
 *   {"declares":H}                  anything at all, the first time
 *
 * A method is its selector after `+` or `-`; its types are those of the result
 * and of each parameter. A type is as `HeaderType` in declarations.ts says: an
 * object or a block, or how Objective-C encodes anything else. `~` is one with
 * no encoding, such as a vector.
 *
 * {"error":message,"header":H,"line":N} is an error in a header, with
 * "fatal":true where Clang gave up on what follows, as it does when an included
 * file is not there. Only for generating code; `declarations.ts` builds and
 * runs it.
 */
#include <stdio.h>
#include <string.h>

/* The part of clang-c/Index.h that is used. Apple ships libclang without it. */
typedef void *CXIndex, *CXTranslationUnit, *CXFile, *CXDiagnostic;
typedef struct { const void *data; unsigned flags; } CXString;
typedef struct { int kind; int xdata; const void *data[3]; } CXCursor;
typedef struct { int kind; void *data[2]; } CXType;
typedef struct { const void *data[2]; unsigned offset; } CXSourceLocation;
typedef int (*CXCursorVisitor)(CXCursor cursor, CXCursor parent, void *data);
typedef int (*CXFieldVisitor)(CXCursor field, void *data);

/* Without the record there are no inclusions to visit, and without attributes in
 * types, nothing says whether an object can be nil. */
enum { CXTranslationUnit_DetailedPreprocessingRecord = 0x01, CXTranslationUnit_SkipFunctionBodies = 0x40, CXTranslationUnit_IncludeAttributedTypes = 0x1000 };
enum { CXDiagnostic_Error = 3, CXDiagnostic_Fatal = 4 };
enum { CXChildVisit_Break = 0, CXChildVisit_Continue = 1 };
enum { CXVisit_Continue = 1 };
enum {
  CXCursor_UnionDecl = 3, CXCursor_ObjCInterfaceDecl = 11, CXCursor_ObjCCategoryDecl = 12, CXCursor_ObjCProtocolDecl = 13,
  CXCursor_ObjCPropertyDecl = 14, CXCursor_ObjCInstanceMethodDecl = 16, CXCursor_ObjCClassMethodDecl = 17,
  CXCursor_TemplateTypeParameter = 27, CXCursor_ObjCSuperClassRef = 40, CXCursor_ObjCProtocolRef = 41, CXCursor_ObjCClassRef = 42, CXCursor_TypeRef = 43,
  CXCursor_FirstPreprocessing = 500, CXCursor_InclusionDirective = 503,
};
enum { CXObjCPropertyAttr_readonly = 0x01, CXObjCPropertyAttr_class = 0x1000 };
enum { CXTypeNullability_NonNull = 0, CXTypeNullability_Nullable = 1, CXTypeNullability_NullableResult = 4 };
enum {
  CXType_Invalid = 0, CXType_Unexposed = 1, CXType_Void = 2, CXType_Bool = 3, CXType_Char_U = 4, CXType_UChar = 5, CXType_UShort = 8, CXType_UInt = 9, CXType_ULong = 10,
  CXType_ULongLong = 11, CXType_Char_S = 13, CXType_SChar = 14, CXType_Short = 16, CXType_Int = 17, CXType_Long = 18,
  CXType_LongLong = 19, CXType_Float = 21, CXType_Double = 22, CXType_ObjCId = 27, CXType_ObjCClass = 28, CXType_ObjCSel = 29,
  CXType_Pointer = 101, CXType_BlockPointer = 102, CXType_Record = 105, CXType_Enum = 106, CXType_ObjCObjectPointer = 109,
  CXType_ConstantArray = 112, CXType_IncompleteArray = 114, CXType_Typedef = 107, CXType_Elaborated = 119,
  CXType_Attributed = 163,
};

extern CXIndex clang_createIndex(int excludeDeclarationsFromPCH, int displayDiagnostics);
extern int clang_parseTranslationUnit2(CXIndex, const char *file, const char *const *args, int count, void *unsaved, unsigned, unsigned options, CXTranslationUnit *);
extern CXCursor clang_getTranslationUnitCursor(CXTranslationUnit);
extern unsigned clang_visitChildren(CXCursor, CXCursorVisitor, void *data);
extern CXString clang_getCursorSpelling(CXCursor);
extern CXString clang_getDeclObjCTypeEncoding(CXCursor);
extern CXSourceLocation clang_getCursorLocation(CXCursor);
extern CXType clang_getCursorType(CXCursor);
extern unsigned clang_Type_visitFields(CXType, CXFieldVisitor, void *data);
extern int clang_getFieldDeclBitWidth(CXCursor);
extern unsigned clang_Cursor_isAnonymous(CXCursor);
extern CXType clang_getCursorResultType(CXCursor);
extern CXCursor clang_Cursor_getArgument(CXCursor, unsigned);
extern int clang_Cursor_getNumArguments(CXCursor);
extern CXType clang_getCanonicalType(CXType);
extern CXType clang_getPointeeType(CXType);
extern CXType clang_getResultType(CXType);
extern CXType clang_getArgType(CXType, unsigned);
extern int clang_getNumArgTypes(CXType);
extern CXCursor clang_getTypeDeclaration(CXType);
extern CXType clang_getEnumDeclIntegerType(CXCursor);
extern CXType clang_Type_getObjCObjectBaseType(CXType);
extern unsigned clang_Type_getNumObjCProtocolRefs(CXType);
extern CXCursor clang_Type_getObjCProtocolDecl(CXType, unsigned);
extern unsigned clang_Type_getNumObjCTypeArgs(CXType);
extern CXType clang_Type_getObjCTypeArg(CXType, unsigned);
extern int clang_Type_getNullability(CXType);
extern CXType clang_Type_getModifiedType(CXType);
extern CXType clang_Type_getNamedType(CXType);
extern CXType clang_getTypedefDeclUnderlyingType(CXCursor);
extern unsigned clang_Cursor_isObjCOptional(CXCursor);
extern unsigned clang_Cursor_getObjCPropertyAttributes(CXCursor, unsigned reserved);
extern CXString clang_Cursor_getObjCPropertyGetterName(CXCursor);
extern CXString clang_Cursor_getObjCPropertySetterName(CXCursor);
extern void clang_getExpansionLocation(CXSourceLocation, CXFile *, unsigned *line, unsigned *column, unsigned *offset);
extern CXString clang_getFileName(CXFile);
extern CXFile clang_getIncludedFile(CXCursor);
extern const char *clang_getCString(CXString);
extern void clang_disposeString(CXString);
extern unsigned clang_getNumDiagnostics(CXTranslationUnit);
extern CXDiagnostic clang_getDiagnostic(CXTranslationUnit, unsigned);
extern int clang_getDiagnosticSeverity(CXDiagnostic);
extern CXSourceLocation clang_getDiagnosticLocation(CXDiagnostic);
extern CXString clang_getDiagnosticSpelling(CXDiagnostic);

static void printEscaped(const char *text) {
  for (; text && *text; text++) {
    unsigned char c = (unsigned char)*text;
    if (c == '"' || c == '\\') printf("\\%c", c);
    else if (c < ' ') printf("\\u%04x", c);
    else putchar(c);
  }
}

static void printText(const char *text) {
  putchar('"');
  printEscaped(text);
  putchar('"');
}

static void print(CXString s) {
  printText(clang_getCString(s));
  clang_disposeString(s);
}

static void printName(CXCursor cursor) { print(clang_getCursorSpelling(cursor)); }

/* A selector after what says whose it is, the class's or an object's. */
static void printMethod(int isClass, CXString selector) {
  printf("\"%c%s\"", isClass ? '+' : '-', clang_getCString(selector));
  clang_disposeString(selector);
}

/* Where something is: `"header":H`, and the line, which it returns. */
static unsigned printHeader(CXSourceLocation location) {
  CXFile file = 0;
  unsigned line = 0;
  clang_getExpansionLocation(location, &file, &line, 0, 0);
  fputs("\"header\":", stdout);
  if (file) print(clang_getFileName(file));
  else printText("");
  return line;
}

/* A header that only includes others passes them on. */
static void noteDeclaring(CXSourceLocation location) {
  static CXFile last = 0;
  CXFile file = 0;
  clang_getExpansionLocation(location, &file, 0, 0, 0);
  if (!file || file == last) return;
  last = file;
  fputs("{\"declares\":", stdout);
  print(clang_getFileName(file));
  puts("}");
}

static int isNamed(CXType type, const char *name) {
  CXString spelling = clang_getCursorSpelling(clang_getTypeDeclaration(type));
  const char *text = clang_getCString(spelling);
  int same = text && strcmp(text, name) == 0;
  clang_disposeString(spelling);
  return same;
}

static int isParameter(CXType type) {
  return type.kind == CXType_Typedef && clang_getTypeDeclaration(type).kind == CXCursor_TemplateTypeParameter;
}

/* What a type is without attributes and other names for it. `instancetype` and
 * a parameter of a class are such names too, of `id`, but say more than it. */
static CXType resolve(CXType type) {
  for (;;) {
    if (type.kind == CXType_Attributed) type = clang_Type_getModifiedType(type);
    else if (type.kind == CXType_Elaborated) type = clang_Type_getNamedType(type);
    else if (type.kind == CXType_Typedef && !isParameter(type) && !isNamed(type, "instancetype")) type = clang_getTypedefDeclUnderlyingType(clang_getTypeDeclaration(type));
    else if (type.kind == CXType_Unexposed) {
      /* What a macro adds, such as `API_AVAILABLE`: an attribute is in it. */
      CXType in = clang_Type_getModifiedType(type);
      if (in.kind == CXType_Invalid) return clang_getCanonicalType(type);
      type = in;
    } else return type;
  }
}

static void printType(CXType type);

static void printTypes(const char *name, unsigned count, CXType (*get)(CXType, unsigned), CXType of) {
  if (!count) return;
  printf(",\"%s\":[", name);
  for (unsigned i = 0; i < count; i++) {
    if (i) putchar(',');
    printType(get(of, i));
  }
  putchar(']');
}

/* Ends an object that `printType` started. */
static void printNullability(CXType type) {
  int n = clang_Type_getNullability(type);
  if (n == CXTypeNullability_NonNull) fputs(",\"nullable\":false", stdout);
  if (n == CXTypeNullability_Nullable || n == CXTypeNullability_NullableResult) fputs(",\"nullable\":true", stdout);
  putchar('}');
}

static const char *encoding(CXType type) {
  switch (type.kind) {
    case CXType_Void: return "v";
    case CXType_Bool: return "B";
    case CXType_Char_S: case CXType_SChar: return "c";
    case CXType_Char_U: case CXType_UChar: return "C";
    case CXType_Short: return "s";
    case CXType_UShort: return "S";
    case CXType_Int: return "i";
    case CXType_UInt: return "I";
    case CXType_Long: case CXType_LongLong: return "q";
    case CXType_ULong: case CXType_ULongLong: return "Q";
    case CXType_Float: return "f";
    case CXType_Double: return "d";
    case CXType_ObjCClass: return "#";
    case CXType_ObjCObjectPointer: return "#"; /* `Class<P>`: `printType` has the others. */
    case CXType_ConstantArray: case CXType_IncompleteArray: return "^v";
    case CXType_Pointer:
      switch (clang_getCanonicalType(clang_getPointeeType(type)).kind) {
        case CXType_ObjCSel: return ":";
        case CXType_Char_S: case CXType_SChar: case CXType_Char_U: case CXType_UChar: return "*";
        default: return "^v";
      }
    case CXType_Enum: return encoding(clang_getCanonicalType(clang_getEnumDeclIntegerType(clang_getTypeDeclaration(type))));
    default: return "~";
  }
}

static int printField(CXCursor field, void *data) {
  (void)data;
  int bits = clang_getFieldDeclBitWidth(field);
  if (bits >= 0) {
    printf("b%d", bits);
  } else {
    CXString text = clang_getDeclObjCTypeEncoding(field);
    printEscaped(clang_getCString(text));
    clang_disposeString(text);
  }
  return CXVisit_Continue;
}

/* A struct or a union, as Objective-C encodes it. Clang does that for what has
 * such a type, which a field is, and not for the type. */
static void printRecord(CXType type) {
  CXCursor declaration = clang_getTypeDeclaration(type);
  CXString name = clang_getCursorSpelling(declaration);
  int isUnion = declaration.kind == CXCursor_UnionDecl;
  printf("\"%c%s=", isUnion ? '(' : '{', clang_Cursor_isAnonymous(declaration) ? "?" : clang_getCString(name));
  clang_disposeString(name);
  clang_Type_visitFields(type, printField, 0);
  printf("%c\"", isUnion ? ')' : '}');
}

static void printType(CXType type) {
  CXType is = resolve(type);
  CXType canonical = clang_getCanonicalType(type);
  if (isParameter(is)) {
    fputs("{\"parameter\":", stdout);
    printName(clang_getTypeDeclaration(is));
    printNullability(type);
  } else if (is.kind == CXType_Typedef) {
    fputs("{\"object\":\"instancetype\"", stdout);
    printNullability(type);
  } else if (canonical.kind == CXType_ObjCId) {
    fputs("{\"object\":\"id\"", stdout);
    printNullability(type);
  } else if (canonical.kind == CXType_ObjCObjectPointer && clang_Type_getObjCObjectBaseType(clang_getPointeeType(canonical)).kind != CXType_ObjCClass) {
    CXType object = clang_getPointeeType(is);
    CXType base = clang_Type_getObjCObjectBaseType(clang_getPointeeType(canonical));
    fputs("{\"object\":", stdout);
    if (base.kind == CXType_ObjCId) printText("id");
    else printName(clang_getTypeDeclaration(base));
    printTypes("args", clang_Type_getNumObjCTypeArgs(object), clang_Type_getObjCTypeArg, object);
    unsigned protocols = clang_Type_getNumObjCProtocolRefs(object);
    for (unsigned i = 0; i < protocols; i++) {
      fputs(i ? "," : ",\"protocols\":[", stdout);
      printName(clang_Type_getObjCProtocolDecl(object, i));
    }
    if (protocols) putchar(']');
    printNullability(type);
  } else if (canonical.kind == CXType_BlockPointer) {
    CXType function = resolve(clang_getPointeeType(is));
    fputs("{\"block\":[", stdout);
    printType(clang_getResultType(function));
    for (int i = 0; i < clang_getNumArgTypes(function); i++) {
      putchar(',');
      printType(clang_getArgType(function, i));
    }
    putchar(']');
    printNullability(type);
  } else if (canonical.kind == CXType_Record) {
    printRecord(canonical);
  } else {
    printText(encoding(canonical));
  }
}

static void printOwner(CXCursor owner) {
  fputs("{\"owner\":", stdout);
  printName(owner);
}

static int visitMember(CXCursor cursor, CXCursor parent, void *data) {
  CXCursor owner = *(CXCursor *)data;
  switch (cursor.kind) {
    case CXCursor_TemplateTypeParameter:
      /* A category names them again. */
      if (parent.kind != CXCursor_ObjCInterfaceDecl) break;
      printOwner(owner);
      fputs(",\"parameter\":", stdout);
      printName(cursor);
      puts("}");
      break;
    case CXCursor_ObjCProtocolRef:
      printOwner(owner);
      fputs(",\"conforms\":", stdout);
      printName(cursor);
      putchar(',');
      printHeader(clang_getCursorLocation(cursor));
      puts("}");
      break;
    case CXCursor_ObjCPropertyDecl: {
      unsigned attributes = clang_Cursor_getObjCPropertyAttributes(cursor, 0);
      printOwner(owner);
      fputs(",\"getter\":", stdout);
      printMethod((attributes & CXObjCPropertyAttr_class) != 0, clang_Cursor_getObjCPropertyGetterName(cursor));
      fputs(",\"setter\":", stdout);
      if (attributes & CXObjCPropertyAttr_readonly) fputs("null", stdout);
      else print(clang_Cursor_getObjCPropertySetterName(cursor));
      putchar(',');
      printHeader(clang_getCursorLocation(cursor));
      puts("}");
      break;
    }
    case CXCursor_ObjCInstanceMethodDecl: case CXCursor_ObjCClassMethodDecl:
      printOwner(owner);
      fputs(",\"method\":", stdout);
      printMethod(cursor.kind == CXCursor_ObjCClassMethodDecl, clang_getCursorSpelling(cursor));
      printf(",\"optional\":%s,", clang_Cursor_isObjCOptional(cursor) ? "true" : "false");
      printHeader(clang_getCursorLocation(cursor));
      fputs(",\"types\":[", stdout);
      printType(clang_getCursorResultType(cursor));
      for (int i = 0; i < clang_Cursor_getNumArguments(cursor); i++) {
        putchar(',');
        printType(clang_getCursorType(clang_Cursor_getArgument(cursor, i)));
      }
      putchar(']');
      if (parent.kind == CXCursor_ObjCProtocolDecl) {
        /* The runtime has no protocol that nothing it loaded mentions. */
        fputs(",\"encoding\":", stdout);
        print(clang_getDeclObjCTypeEncoding(cursor));
      }
      puts("}");
      break;
    default: break;
  }
  return CXChildVisit_Continue;
}

/* A category starts with the class it is of. */
static int visitCategory(CXCursor cursor, CXCursor parent, void *owner) {
  if (cursor.kind != CXCursor_ObjCClassRef) return CXChildVisit_Continue;
  *(CXCursor *)owner = cursor;
  return CXChildVisit_Break;
}

/* What a class inherits: its superclass, and then what that is generic over,
 * after the superclass again. */
static int visitSuperclass(CXCursor cursor, CXCursor parent, void *data) {
  int *count = data;
  if (cursor.kind == CXCursor_ObjCSuperClassRef) {
    fputs(",\"superclass\":", stdout);
    printName(cursor);
    fputs(",\"inherits\":[", stdout);
    *count = 1;
    return CXChildVisit_Continue;
  }
  if (!*count) return CXChildVisit_Continue;
  if (cursor.kind != CXCursor_TypeRef && cursor.kind != CXCursor_ObjCClassRef) return CXChildVisit_Break;
  if (*count > 2) putchar(',');
  if ((*count)++ > 1) printName(cursor);
  return CXChildVisit_Continue;
}

static int visitTop(CXCursor cursor, CXCursor parent, void *data) {
  CXCursor owner = cursor;
  if (cursor.kind == CXCursor_InclusionDirective) {
    CXFile file = clang_getIncludedFile(cursor);
    if (!file) return CXChildVisit_Continue;
    fputs("{\"includes\":", stdout);
    print(clang_getFileName(file));
    putchar(',');
    printHeader(clang_getCursorLocation(cursor));
    puts("}");
    return CXChildVisit_Continue;
  }
  if (cursor.kind < CXCursor_FirstPreprocessing) noteDeclaring(clang_getCursorLocation(cursor));
  if (cursor.kind == CXCursor_ObjCCategoryDecl) clang_visitChildren(cursor, visitCategory, &owner);
  else if (cursor.kind == CXCursor_ObjCInterfaceDecl || cursor.kind == CXCursor_ObjCProtocolDecl) {
    fputs(cursor.kind == CXCursor_ObjCProtocolDecl ? "{\"protocol\":" : "{\"class\":", stdout);
    printName(cursor);
    int inherits = 0;
    clang_visitChildren(cursor, visitSuperclass, &inherits);
    fputs(inherits ? "]," : ",", stdout);
    printHeader(clang_getCursorLocation(cursor));
    puts("}");
  } else return CXChildVisit_Continue;
  clang_visitChildren(cursor, visitMember, &owner);
  return CXChildVisit_Continue;
}

int main(int argc, char **argv) {
  CXTranslationUnit unit;
  int failed = clang_parseTranslationUnit2(
    clang_createIndex(0, 0), argv[1], (const char *const *)(argv + 2), argc - 2, 0, 0,
    CXTranslationUnit_DetailedPreprocessingRecord | CXTranslationUnit_SkipFunctionBodies | CXTranslationUnit_IncludeAttributedTypes, &unit);
  if (failed) {
    fprintf(stderr, "libclang error %d\n", failed);
    return 1;
  }
  for (unsigned i = 0; i < clang_getNumDiagnostics(unit); i++) {
    CXDiagnostic diagnostic = clang_getDiagnostic(unit, i);
    int severity = clang_getDiagnosticSeverity(diagnostic);
    if (severity < CXDiagnostic_Error) continue;
    fputs("{\"error\":", stdout);
    print(clang_getDiagnosticSpelling(diagnostic));
    printf(",\"fatal\":%s,", severity == CXDiagnostic_Fatal ? "true" : "false");
    printf(",\"line\":%u}\n", printHeader(clang_getDiagnosticLocation(diagnostic)));
  }
  clang_visitChildren(clang_getTranslationUnitCursor(unit), visitTop, 0);
  return 0;
}
