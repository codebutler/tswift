// How long apps take to show a window, and what they use.
//
//   swiftc -O benchmarks/launch.swift -o /tmp/launch
//   /tmp/launch 5 swift=<path of an executable> ts=<path of another>
//
// Starts each in turn, as many times as asked. The time is from posix_spawn until
// the window server has a window of it on screen. Prints the round, the name, that
// time and the CPU time by then, the CPU time 3 s later, and the memory then, in MB.
import AppKit
import Darwin
let rounds = Int(CommandLine.arguments[1])!
let apps = CommandLine.arguments.dropFirst(2).map { a -> (String, String) in
  let i = a.firstIndex(of: "=")!; return (String(a[..<i]), String(a[a.index(after: i)...])) }
func usage(_ pid: pid_t) -> (cpu: Double, mb: Double) {
  var info = rusage_info_v4()
  _ = withUnsafeMutablePointer(to: &info) { $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) } }
  var tb = mach_timebase_info(); mach_timebase_info(&tb)
  let ns = Double(info.ri_user_time + info.ri_system_time) * Double(tb.numer) / Double(tb.denom)
  return (ns / 1e9, Double(info.ri_phys_footprint) / 1048576)
}
func onScreen(_ pid: pid_t) -> Bool {
  let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
  return all.contains { ($0[kCGWindowOwnerPID as String] as? pid_t) == pid && ($0[kCGWindowLayer as String] as? Int) == 0
    && (($0[kCGWindowBounds as String] as? [String: Double])?["Height"] ?? 0) > 200 }
}
setvbuf(stdout, nil, _IOLBF, 0)
for r in 0..<rounds {
  for (name, path) in apps {
    var pid: pid_t = 0
    var actions: posix_spawn_file_actions_t?; posix_spawn_file_actions_init(&actions)
    posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0); posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0)
    var argv: [UnsafeMutablePointer<CChar>?] = [strdup(path), strdup("-ApplePersistenceIgnoreState"), strdup("YES"), nil]
    let start = DispatchTime.now().uptimeNanoseconds
    guard posix_spawn(&pid, path, &actions, nil, &argv, environ) == 0 else { print("cannot start \(path)"); continue }
    var shown: Double? = nil; var cpuAt = 0.0
    while DispatchTime.now().uptimeNanoseconds - start < 20_000_000_000 {
      if onScreen(pid) { shown = Double(DispatchTime.now().uptimeNanoseconds - start) / 1e9; cpuAt = usage(pid).cpu; break }
      usleep(4000)
    }
    sleep(3)
    let after = usage(pid)
    print("\(r)\t\(name)\t\(shown.map { String(format: "%.3f", $0) } ?? "none")\t\(String(format: "%.3f\t%.3f\t%.0f", cpuAt, after.cpu, after.mb))")
    kill(pid, SIGKILL); var status: Int32 = 0; waitpid(pid, &status, 0)
  }
}
