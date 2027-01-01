package expo.modules.noutubeview

import java.io.InputStream
import java.io.OutputStream

internal class NouDownloadJob(val url: String) {
  private val lock = Any()
  private var thread: Thread? = null

  @Volatile
  var isCancelled = false
    private set

  fun cancel() = synchronized(lock) {
    isCancelled = true
    thread?.interrupt()
  }

  fun throwIfCancelled() {
    if (isCancelled) throw InterruptedException("Cancelled")
  }

  fun copy(input: InputStream, output: OutputStream) {
    val buffer = ByteArray(64 * 1024)
    while (true) {
      throwIfCancelled()
      val count = input.read(buffer)
      if (count < 0) return
      output.write(buffer, 0, count)
    }
  }

  /**
   * Runs a blocking call that cancel() interrupts. An interrupted YoutubeDL.execute destroys its
   * process, whereas destroyProcessById looks for child processes by the wrong id.
   */
  fun <T> runInterruptibly(block: () -> T): T {
    synchronized(lock) {
      throwIfCancelled()
      thread = Thread.currentThread()
    }
    try {
      return block()
    } finally {
      synchronized(lock) {
        thread = null
        // The thread is reused, a late interrupt must not reach the next download.
        Thread.interrupted()
      }
    }
  }
}

/** The running download and the ones waiting for it. */
internal class NouDownloadJobs {
  private val jobs = mutableListOf<NouDownloadJob>()

  fun add(url: String) = NouDownloadJob(url).also { synchronized(jobs) { jobs.add(it) } }

  fun remove(job: NouDownloadJob) {
    synchronized(jobs) { jobs.remove(job) }
  }

  fun cancel(url: String) {
    synchronized(jobs) { jobs.filter { it.url == url } }.forEach { it.cancel() }
  }
}
