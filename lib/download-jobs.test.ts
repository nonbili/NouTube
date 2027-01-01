import { afterEach, beforeEach, expect, it } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cancelJobs, finishJob, removeOutputs, startJob } from '../desktop/src/main/lib/download-jobs'

const stem = 'Title [18]'
let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'noutube-jobs-'))
  writeFileSync(join(dir, `${stem}.mp4`), '')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const startWithStem = async (url: string) => {
  const job = await startJob(url)
  job.stems.add(stem)
  return job
}

it('removes the files of a cancelled download', async () => {
  const job = await startWithStem('a')
  cancelJobs('a')
  await removeOutputs(dir, job, new Set())
  finishJob('a', job)
  expect(readdirSync(dir)).toEqual([])
})

it('keeps files that another download, running or finished, has the same names for', async () => {
  const job = await startWithStem('a')
  const other = await startWithStem('b')
  cancelJobs('a')
  await removeOutputs(dir, job, new Set())
  expect(readdirSync(dir)).toHaveLength(1)
  finishJob('b', other)
  await removeOutputs(dir, job, new Set())
  expect(readdirSync(dir)).toHaveLength(1)
  finishJob('a', job)
})
