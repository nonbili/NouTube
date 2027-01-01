import { afterEach, describe, expect, it } from 'bun:test'
import { getSettingsSnapshot, settings$ } from '@/states/settings'
import { settingsSyncer } from './settings'

describe('settings sync', () => {
  const original = settings$.sponsorBlockMode.peek()
  afterEach(() => settings$.sponsorBlockMode.set(original))

  it('keeps the SponsorBlock mode when an older app wrote the document', () => {
    settings$.sponsorBlockMode.set('manual')
    const { sponsorBlockMode, ...older } = getSettingsSnapshot()
    settingsSyncer.setValue(older as never)
    expect(settings$.sponsorBlockMode.peek()).toBe('manual')
  })

  it('takes the SponsorBlock mode another device chose', () => {
    settings$.sponsorBlockMode.set('manual')
    settingsSyncer.setValue({ ...getSettingsSnapshot(), sponsorBlockMode: 'auto' })
    expect(settings$.sponsorBlockMode.peek()).toBe('auto')
  })
})
