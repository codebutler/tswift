/** Delegates written in TypeScript with the generated `make…`: Objective-C
 *  calls them, and they are given objects of the classes in the headers. */
import { CFunction, dlopen, FFIType, type Pointer } from "bun:ffi";
import { expect, test } from "bun:test";
import { NSCollectionView } from "tswift/objc/AppKit/NSCollectionView";
import { makeNSCollectionViewDelegate } from "tswift/objc/AppKit/protocols/NSCollectionViewDelegate";
import { NSURLSession } from "tswift/objc/Foundation/NSURLSession";
import { NSOperationQueue } from "tswift/objc/Foundation/NSOperationQueue";
import { NSURL } from "tswift/objc/Foundation/NSURL";
import { NSURLSessionConfiguration } from "tswift/objc/Foundation/NSURLSessionConfiguration";
import { makeNSURLSessionDataDelegate } from "tswift/objc/Foundation/protocols/NSURLSessionDataDelegate";
import { makeNSURLSessionDelegate } from "tswift/objc/Foundation/protocols/NSURLSessionDelegate";
import { makeGKLocalPlayerListener } from "tswift/objc/GameKit/protocols/GKLocalPlayerListener";
import { NSObject } from "tswift/objc/ObjCRuntime/NSObject";
import { objc } from "tswift/objc";

const { symbols: dl } = dlopen("libdl.dylib", {
  dlsym: { args: [FFIType.u64, FFIType.cstring], returns: FFIType.u64 },
});
const msgSend = Number(dl.dlsym(BigInt(-2), Buffer.from("objc_msgSend\0"))) as Pointer;

test("a delegate is given the session itself", () => {
  let given: NSURLSession | null = null;
  const delegate = NSObject.wrap(
    makeNSURLSessionDelegate({
      URLSessionDidFinishEventsForBackgroundURLSession: (session) => {
        given = session;
      },
    }),
  );
  const session = NSURLSession.sharedSession;
  session.sessionDescription = "the one";
  delegate.performSelector_withObject(
    objc.sel("URLSessionDidFinishEventsForBackgroundURLSession:"),
    session,
  );
  expect(given!._ptr).toBe(session._ptr);
  expect((given as unknown as NSURLSession).sessionDescription?.UTF8String).toBe("the one");
});

test("and a point between two objects", () => {
  let given: unknown;
  const delegate = makeNSCollectionViewDelegate({
    collectionView_draggingSession_endedAtPoint_dragOperation: (
      view,
      session,
      point,
      operation,
    ) => {
      given = [view.isSelectable, session, point, operation];
    },
  });
  const view = NSCollectionView.alloc()
    .init();
  view.isSelectable = true;
  const { u64, f64 } = FFIType;
  CFunction({ ptr: msgSend, args: [u64, u64, u64, u64, f64, f64, u64], returns: FFIType.void })(
    delegate._ptr,
    objc.sel("collectionView:draggingSession:endedAtPoint:dragOperation:"),
    view._ptr,
    0n,
    12.5,
    34.75,
    16n,
  );
  expect(given).toEqual([true, null, { x: 12.5, y: 34.75 }, 16n]);
});

/** Reads this file through a session, whose delegate decides with `disposition`
 *  whether to go on once it has the response. */
async function read(
  disposition: number,
): Promise<{ readonly bytes: bigint; readonly failed: bigint | null }> {
  let bytes = 0n;
  const done = Promise.withResolvers<bigint | null>();
  const delegate = makeNSURLSessionDataDelegate({
    URLSession_dataTask_didReceiveResponse_completionHandler: (
      _session,
      _task,
      _response,
      decide,
    ) => {
      // As late as a program that asks someone.
      setTimeout(() => decide(BigInt(disposition)), 5);
    },
    URLSession_dataTask_didReceiveData: (_session, _task, data) => {
      bytes += data.length;
    },
    // One of NSURLSessionTaskDelegate's.
    URLSession_task_didCompleteWithError: (_session, _task, error) => {
      done.resolve(error === null ? null : error.code);
    },
  });
  const session = NSURLSession.sessionWithConfiguration_delegate_delegateQueue(
    NSURLSessionConfiguration.ephemeralSessionConfiguration,
    delegate,
    NSOperationQueue.alloc()
      .init(),
  );
  session
    .dataTaskWithURL(NSURL.fileURLWithPath(import.meta.path))
    .resume();
  const failed = await done.promise;
  session.finishTasksAndInvalidate();
  return { bytes, failed };
}

test("a delegate answers with the function it is given, and has the methods of the protocols its own refines", async () => {
  const [allowed, cancelled] = await Promise.all([read(1), read(0)]);
  expect(allowed).toEqual({ bytes: BigInt(Bun.file(import.meta.path).size), failed: null });
  expect(cancelled).toEqual({ bytes: 0n, failed: -999n });
});

test("it need not have any of its own", () => {
  const listener = NSObject.wrap(makeGKLocalPlayerListener({ player_wantsToQuitMatch: () => {} }));
  expect(listener.respondsToSelector(objc.sel("player:wantsToQuitMatch:"))).toBe(true);
  expect(listener.respondsToSelector(objc.sel("player:didAcceptInvite:"))).toBe(false);
});
