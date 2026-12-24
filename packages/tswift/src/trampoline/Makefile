DYLIB = libtrampoline.dylib

# SDK path. `xcrun` is a shim that refuses to run until the Xcode license has
# been accepted, which is not something a build of this dylib needs, so an
# explicit SDK wins when one is supplied:
#   make SDK=/Applications/Xcode.app/.../MacOSX27.0.sdk
# It must match the `swiftc` on PATH — the Swift stdlib's swiftinterface
# records the compiler that built it and refuses a different one.
SDK ?= $(shell xcrun --show-sdk-path)

# Clang's default module cache lives under the user's per-session temp dir,
# which a sandboxed build cannot write. Keeping it beside the objects makes
# the build depend only on this directory.
MODULE_CACHE ?= .modulecache

# The Swift types SwiftUI calls back into. A dylib of its own, so that programs
# which never show a view do not load SwiftUI.
ADAPTERS = libswiftui_adapters.dylib

# Apple's functions that exist only as source, and default arguments: written
# from the SDK's interfaces by the script, a library for each module.
CLIENT = client/modules.json
BUN ?= bun

all: $(DYLIB) $(ADAPTERS) $(CLIENT)

$(CLIENT): ../../scripts/build-client-library.ts $(wildcard ../codegen/*.ts)
	$(BUN) run ../../scripts/build-client-library.ts

PARTS = action_callback bs_callback_context bs_standard_library bs_task_executor callback_release_queue closure_entry cross_thread method_entry objc_call objc_callback objc_safe swift_async swift_call
ARM64_OBJS  = $(PARTS:%=%_arm64.o)
X86_64_OBJS = $(PARTS:%=%_x86_64.o)

# Foundation and libobjc are for objc_safe.m, CoreFoundation for the run loop.
LINK = -platform_version macos 14.0 14.0 -L$(SDK)/usr/lib -lSystem -lobjc -F$(SDK)/System/Library/Frameworks -framework CoreFoundation -framework Foundation -L$(SDK)/usr/lib/swift -lswift_Concurrency -lswiftCore
$(DYLIB): $(ARM64_OBJS) $(X86_64_OBJS)
	ld -dylib -arch arm64 -o libtramp_arm64.dylib $(ARM64_OBJS) $(LINK)
	ld -dylib -arch x86_64 -o libtramp_x86_64.dylib $(X86_64_OBJS) $(LINK)
	lipo -create libtramp_arm64.dylib libtramp_x86_64.dylib -output $(DYLIB)
	rm -f $(ARM64_OBJS) $(X86_64_OBJS) libtramp_arm64.dylib libtramp_x86_64.dylib

$(ADAPTERS): swiftui_adapters.swift
	swiftc -emit-library -module-name swiftui_adapters -target arm64-apple-macos14.0 -sdk $(SDK) -module-cache-path $(MODULE_CACHE) -O -wmo -parse-as-library -o libadapters_arm64.dylib $<
	swiftc -emit-library -module-name swiftui_adapters -target x86_64-apple-macos14.0 -sdk $(SDK) -module-cache-path $(MODULE_CACHE) -O -wmo -parse-as-library -o libadapters_x86_64.dylib $<
	lipo -create libadapters_arm64.dylib libadapters_x86_64.dylib -output $@
	rm -f libadapters_arm64.dylib libadapters_x86_64.dylib

# What programs use is compiled here, so that they need no Swift compiler. The
# adapters above and the Swift parts have no main, hence `-parse-as-library`.
SWIFT_PART = swiftc -emit-object -sdk $(SDK) -module-cache-path $(MODULE_CACHE) -O -wmo -parse-as-library
C_PART = clang -mmacosx-version-min=14.0 -O2 -Wall -c

%_arm64.o: %.swift
	$(SWIFT_PART) -target arm64-apple-macos14.0 -o $@ $<
%_x86_64.o: %.swift
	$(SWIFT_PART) -target x86_64-apple-macos14.0 -o $@ $<

%_arm64.o: %.c swift_call.h
	$(C_PART) -arch arm64 -o $@ $<
%_x86_64.o: %.c swift_call.h
	$(C_PART) -arch x86_64 -o $@ $<

%_arm64.o: %.m
	$(C_PART) -arch arm64 -fobjc-arc -fno-objc-arc-exceptions -o $@ $<
%_x86_64.o: %.m
	$(C_PART) -arch x86_64 -fobjc-arc -fno-objc-arc-exceptions -o $@ $<

%_arm64.o: %_arm64.s
	as -arch arm64 -mmacosx-version-min=14.0 -o $@ $<
%_x86_64.o: %_x86_64.s
	as -arch x86_64 -mmacosx-version-min=14.0 -o $@ $<

clean:
	rm -rf *.o *.dylib client $(MODULE_CACHE)
