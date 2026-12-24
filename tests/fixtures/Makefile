# Clang's default module cache lives under the user's per-session temp dir,
# which a sandboxed build cannot write. Keeping it beside the fixtures makes
# the build depend only on this directory.
MODULE_CACHE ?= .modulecache
SWIFTC ?= swiftc -module-cache-path $(MODULE_CACHE)
TRAMPOLINE = ../../packages/tswift/src/trampoline

all: libtest-swift-call.dylib libxthread-fixture.dylib libobjc-callback-fixture.dylib generated/modules.txt

# Libraries called as a program would, through what `tswift` makes of their
# interfaces. One run for all of them: most of it is reading Apple's.
DESCRIBED = own-library own-library-user types async existential typed-errors
interface = generated/$(subst -,,test$(1)).swiftinterface

generated/modules.txt: $(DESCRIBED:%=libtest-%.dylib) $(wildcard ../../packages/tswift/src/codegen/*.ts)
	bun ../../packages/tswift/src/codegen/cli-library.ts $(foreach f,$(DESCRIBED),$(call interface,$(f)) libtest-$(f).dylib) --out generated
	echo $(DESCRIBED) > $@

define described
libtest-$(1).dylib: test-$(1).swift
	mkdir -p generated
	$(SWIFTC) -swift-version 5 -enable-library-evolution -emit-library $$< -o $$@ -module-name $(subst -,,test$(1)) \
	  -emit-module-interface-path $(call interface,$(1)) -I generated -Xlinker -undefined -Xlinker dynamic_lookup
endef
$(foreach f,$(DESCRIBED),$(eval $(call described,$(f))))
libtest-own-library-user.dylib: libtest-own-library.dylib

# Called by symbol, without a description.
libtest-swift-call.dylib: test-swift-call.swift
	$(SWIFTC) -emit-library $< -o $@ -module-name testswiftcall

libxthread-fixture.dylib: xthread-fixture.c $(TRAMPOLINE)/libtrampoline.dylib
	cc -dynamiclib -o $@ $< -L$(TRAMPOLINE) -ltrampoline -Wl,-rpath,@loader_path/$(TRAMPOLINE)

libobjc-callback-fixture.dylib: objc-callback-fixture.c
	cc -dynamiclib -fblocks -o $@ $< -lobjc

clean:
	rm -rf *.dylib generated $(MODULE_CACHE)
