import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs/promises'
import path from 'path'

export type DownloadJob = {
  cancelled: boolean
  proc?: ChildProcess
  // See getOutputStem. Two videos can share one, when they have the same title and format.
  stems: Set<string>
  // Stems of other downloads that finished while this one was running.
  keptStems: Set<string>
  finished: Promise<void>
  finish: () => void
}

const jobs = new Map<string, Set<DownloadJob>>()

const allJobs = () => [...jobs.values()].flatMap((active) => [...active])

// yt-dlp starts ffmpeg, and its own executable runs as two processes, so the whole tree has to go.
// Elsewhere than on Windows that takes a process group, i.e. spawning it with `detached`.
const killTree = (proc: ChildProcess) => {
  if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }).on('error', () => proc.kill())
    return
  }
  try {
    process.kill(-proc.pid, 'SIGKILL')
  } catch {
    proc.kill('SIGKILL')
  }
}

/* Registers a download. A cancelled one of the same video is given the time to remove its files,
 * which may have the same names. */
export const startJob = async (url: string): Promise<DownloadJob> => {
  const { promise: finished, resolve: finish } = Promise.withResolvers<void>()
  const job: DownloadJob = { cancelled: false, stems: new Set(), keptStems: new Set(), finished, finish }
  const active = jobs.get(url) ?? new Set()
  const cancelled = [...active].filter((other) => other.cancelled)
  active.add(job)
  jobs.set(url, active)
  await Promise.all(cancelled.map((other) => other.finished))
  return job
}

export const finishJob = (url: string, job: DownloadJob) => {
  const active = jobs.get(url)
  active?.delete(job)
  if (!active?.size) jobs.delete(url)
  if (!job.cancelled) {
    for (const other of allJobs()) job.stems.forEach((stem) => other.keptStems.add(stem))
  }
  job.finish()
}

export const cancelJobs = (url: string) => {
  for (const job of jobs.get(url) ?? []) {
    job.cancelled = true
    if (job.proc) killTree(job.proc)
  }
}

/* The part of an output path that all files of one download share: "<title> [<format id>]". */
export const getOutputStem = (filePath: string) => {
  const name = path.basename(filePath)
  return name.slice(0, name.lastIndexOf(']') + 1)
}

/* Removes what a cancelled download left behind, except for files that were there before it or may
 * belong to another download. */
export const removeOutputs = async (dir: string, job: DownloadJob, existing?: Set<string>) => {
  if (!existing) return
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const isShared = (stem: string) =>
    job.keptStems.has(stem) || allJobs().some((other) => other !== job && other.stems.has(stem))
  const stems = [...job.stems].filter((stem) => stem && !isShared(stem))
  const leftovers = names.filter(
    (name) => !existing.has(name) && stems.some((stem) => name.startsWith(`${stem}.`)),
  )
  await Promise.all(leftovers.map((name) => fs.rm(path.join(dir, name), { force: true }).catch(() => {})))
}
