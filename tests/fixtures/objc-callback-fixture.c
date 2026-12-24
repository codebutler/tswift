// Calls Objective-C methods and blocks as a compiled program does, for
// tests/objc/callback.test.ts. Each function is a type of method; what it sends
// is in the test too.

#include <objc/message.h>
#include <objc/runtime.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

typedef struct { double a, b, c, d; } four_doubles;
typedef struct { float a, b, c; } three_floats;
typedef struct { int64_t a; double b; } mixed;
typedef struct { int64_t a, b, c; } large;
typedef struct { uint8_t a; int32_t b; int16_t c; } small;
typedef struct { struct { int32_t a; int8_t b; } inner; int8_t c; } nested;

#define SEND(result, ...) ((result (*)(id, SEL, __VA_ARGS__))objc_msgSend)
#define GET(result) ((result (*)(id, SEL))objc_msgSend)

// One of each kind while there are registers.
double fixture_registers(id object, SEL selector) {
  return SEND(double, int8_t, uint8_t, float, four_doubles, mixed, bool)(
      object, selector, -5, 250, 1.5f, (four_doubles){1, 2, 3, 4}, (mixed){-7, 0.25}, true);
}

// More than fit: `large` by its address, then everything on the stack.
int16_t fixture_stack(id object, SEL selector) {
  return SEND(int16_t, large, small, nested, four_doubles, int64_t, three_floats, four_doubles, mixed, int8_t, int16_t, three_floats, float, int8_t, double)(
      object, selector, (large){1, -2, 3}, (small){200, -70000, -300}, (nested){{9, -9}, 8}, (four_doubles){1, 2, 3, 4}, 11,
      (three_floats){0.5f, 1.5f, 2.5f}, (four_doubles){5, 6, 7, 8}, (mixed){12, 12.5}, -1, -2, (three_floats){3.5f, 4.5f, 5.5f}, 6.5f, -3, 7.5);
}

four_doubles fixture_four_doubles(id object, SEL selector) { return GET(four_doubles)(object, selector); }
three_floats fixture_three_floats(id object, SEL selector) { return GET(three_floats)(object, selector); }
mixed fixture_mixed(id object, SEL selector) { return GET(mixed)(object, selector); }
small fixture_small(id object, SEL selector) { return GET(small)(object, selector); }
large fixture_large(id object, SEL selector) {
#if __x86_64__
  return ((large (*)(id, SEL))objc_msgSend_stret)(object, selector);
#else
  return GET(large)(object, selector);
#endif
}
int32_t fixture_int(id object, SEL selector) { return GET(int8_t)(object, selector); }

// The same results, written where the test can read them.
#define STORE(type) void fixture_store_##type(id object, SEL selector, type *out) { *out = fixture_##type(object, selector); }
STORE(four_doubles) STORE(three_floats) STORE(mixed) STORE(small) STORE(large)

// `-[object selector: argument]` on another thread.
typedef struct { id object, argument; SEL selector; uint64_t result; atomic_bool done; } call_t;

static void *call_main(void *p) {
  call_t *call = p;
  call->result = SEND(uint64_t, id)(call->object, call->selector, call->argument);
  // The caller of the method need not keep what it gave.
  atomic_store(&call->done, true);
  return NULL;
}

call_t *fixture_call_on_thread(id object, SEL selector, id argument) {
  call_t *call = calloc(1, sizeof *call);
  *call = (call_t){.object = object, .argument = argument, .selector = selector};
  pthread_t thread;
  pthread_create(&thread, NULL, call_main, call);
  pthread_detach(thread);
  return call;
}
bool fixture_done(call_t *call) { return atomic_load(&call->done); }
uint64_t fixture_result(call_t *call) { return call->result; }

// Releases its argument as soon as the method has returned.
void fixture_call_and_release(id object, SEL selector, id argument) {
  SEND(void, id)(object, selector, argument);
  ((void (*)(id, SEL))objc_msgSend)(argument, sel_registerName("release"));
}

// What an object is after the pool that the method's caller had is gone.
uint64_t fixture_retained_result(id object, SEL selector) {
  extern void *objc_autoreleasePoolPush(void);
  extern void objc_autoreleasePoolPop(void *);
  extern id objc_retain(id);
  void *pool = objc_autoreleasePoolPush();
  id result = objc_retain(GET(id)(object, selector));
  objc_autoreleasePoolPop(pool);
  return (uint64_t)result;
}

// Methods written in C, which say what they were given: 0 if it is right, and
// otherwise the number of the first argument that is not.
#define CHECK(n, condition) if (!(condition)) return n
int32_t method_takes(id self, SEL _cmd, int8_t a, mixed b, four_doubles c, large d, three_floats e, small f, nested g, int64_t h, four_doubles i, mixed j, int8_t k, int16_t l, three_floats m, float n, double o) {
  CHECK(1, a == -5);
  CHECK(2, b.a == -7 && b.b == 0.25);
  CHECK(3, c.a == 1 && c.b == 2 && c.c == 3 && c.d == 4);
  CHECK(4, d.a == 1 && d.b == -2 && d.c == 3);
  CHECK(5, e.a == 0.5f && e.b == 1.5f && e.c == 2.5f);
  CHECK(6, f.a == 200 && f.b == -70000 && f.c == -300);
  CHECK(7, g.inner.a == 9 && g.inner.b == -9 && g.c == 8);
  CHECK(8, h == 11);
  CHECK(9, i.a == 5 && i.b == 6 && i.c == 7 && i.d == 8);
  CHECK(10, j.a == 12 && j.b == 12.5);
  CHECK(11, k == -1);
  CHECK(12, l == -2);
  CHECK(13, m.a == 3.5f && m.b == 4.5f && m.c == 5.5f);
  CHECK(14, n == 6.5f);
  CHECK(15, o == 7.5);
  return 0;
}
four_doubles method_four_doubles(id self, SEL _cmd, int64_t n) { return (four_doubles){n, n + 1, n + 2, n + 3}; }
three_floats method_three_floats(id self, SEL _cmd, int64_t n) { return (three_floats){n, n + 1, n + 2}; }
mixed method_mixed(id self, SEL _cmd, int64_t n) { return (mixed){n, n + 0.5}; }
small method_small(id self, SEL _cmd, int64_t n) { return (small){n, -n, n + 1}; }
large method_large(id self, SEL _cmd, int64_t n) { return (large){n, -n, n + 1}; }

// Blocks that a method is given. They are on this function's stack, and have
// `captured`, whose last reference may be theirs.
typedef int64_t (^counter)(int64_t);

void fixture_give_scalars(id object, SEL selector, counter captured) {
  SEND(void, double (^)(id, int8_t, mixed, bool, float))(object, selector, ^double(id given, int8_t a, mixed b, bool c, float d) {
    return captured(a) + b.a + b.b + (c ? 1000 : 0) + d + (given == NULL ? 0 : 10000);
  });
}
void fixture_give_large(id object, SEL selector, counter captured) {
  SEND(void, large (^)(large))(object, selector, ^large(large a) { return (large){captured(a.a), a.b, a.c}; });
}
void fixture_give_taker(id object, SEL selector, counter captured) {
  SEND(void, int64_t (^)(counter))(object, selector, ^int64_t(counter a) { return a == NULL ? -1 : captured(a(5)); });
}
void fixture_give_maker(id object, SEL selector, counter captured) {
  SEND(void, counter (^)(const char *))(object, selector, ^counter(const char *text) { return text[0] == 'y' ? captured : (counter)NULL; });
}
void fixture_give_nothing(id object, SEL selector) { SEND(void, counter)(object, selector, NULL); }

// The address of the block that an object gives back when given `block`.
bool fixture_gives_back(id object, SEL selector, counter block) { return SEND(counter, counter)(object, selector, block) == block; }

// Calls the block that a method gives.
int64_t fixture_call_given(id object, SEL selector, int64_t n) {
  extern void *objc_autoreleasePoolPush(void);
  extern void objc_autoreleasePoolPop(void *);
  void *pool = objc_autoreleasePoolPush();
  counter given = GET(counter)(object, selector);
  int64_t result = given == NULL ? -1 : given(n);
  objc_autoreleasePoolPop(pool);
  return result;
}
