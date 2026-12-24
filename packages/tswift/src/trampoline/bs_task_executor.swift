//
//  bs_task_executor.swift — runs a task on the thread that resumes it.
//
//  An async closure written in TypeScript leaves its task suspended while the
//  JavaScript thread runs it. What it calls then has to run in that task, and
//  now: the JavaScript thread waits for the result. So the task is resumed on
//  this executor, which does not put it in a queue (swift_async.c).
//

private final class BSTaskExecutor: SerialExecutor {
    /// Only the JavaScript thread resumes anything here, which is the main one.
    func enqueue(_ job: consuming ExecutorJob) {
        UnownedJob(job).runSynchronously(on: MainActor.sharedUnownedExecutor)
    }

    func asUnownedSerialExecutor() -> UnownedSerialExecutor {
        UnownedSerialExecutor(ordinary: self)
    }
}

private let executor = BSTaskExecutor()

/// The two words of a `SerialExecutorRef` (include/swift/ABI/Executor.h).
@_cdecl("bs_task_executor")
public func bs_task_executor(_ out: UnsafeMutableRawPointer) {
    out.storeBytes(of: executor.asUnownedSerialExecutor(), as: UnownedSerialExecutor.self)
}
