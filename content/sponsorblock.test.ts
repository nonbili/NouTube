import { describe, expect, it } from 'bun:test'
import { fileURLToPath } from 'node:url'

function run(mode: string) {
  const result = Bun.spawnSync([
    process.execPath, '--tsconfig-override', fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
    fileURLToPath(new URL('../test/sponsorblock-mode.ts', import.meta.url)), mode,
  ])
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return JSON.parse(result.stdout.toString().trim().split('\n').at(-1)!)
}

describe('SponsorBlock modes', () => {
  it('shows a skip button inside a segment in manual mode and only seeks when it is pressed', () => {
    expect(run('manual')).toEqual({
      before: false, inside: true, after: false, again: true, afterClick: false,
      afterOff: false, afterOn: true, afterEnd: false, seeksInside: [], seeks: [20],
    })
  }, 15000)

  it('skips without a button in auto mode', () => {
    expect(run('auto')).toEqual({
      before: false, inside: false, after: false, again: false, afterClick: false,
      afterOff: false, afterOn: false, afterEnd: false, seeksInside: [20], seeks: [20, 20, 20],
    })
  }, 15000)
})
