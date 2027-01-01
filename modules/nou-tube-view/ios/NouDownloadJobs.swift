import Foundation

final class NouDownloadJob {
  let url: String
  private let lock = NSLock()
  private var cancelled = false

  init(url: String) { self.url = url }

  var isCancelled: Bool { lock.withLock { cancelled } }
  func cancel() { lock.withLock { cancelled = true } }
}

/// The running download and the ones waiting for it.
final class NouDownloadJobs {
  private let lock = NSLock()
  private var jobs: [NouDownloadJob] = []

  func add(_ url: String) -> NouDownloadJob {
    let job = NouDownloadJob(url: url)
    lock.withLock { jobs.append(job) }
    return job
  }

  func remove(_ job: NouDownloadJob) {
    lock.withLock { jobs.removeAll { $0 === job } }
  }

  func cancel(_ url: String) {
    lock.withLock { jobs }.filter { $0.url == url }.forEach { $0.cancel() }
  }
}
