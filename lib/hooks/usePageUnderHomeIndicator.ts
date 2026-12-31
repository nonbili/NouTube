import { useValue } from '@legendapp/state/react'
import { isIos } from '@/lib/utils'
import { settings$ } from '@/states/settings'
import { ui$ } from '@/states/ui'

/**
 * True when the page can run to the bottom edge of an iOS screen, under the home
 * indicator. Only m.youtube.com pads its own bottom bar with the safe area;
 * YouTube Music, the desktop site and login pages do not. The bottom toolbar and
 * the panels that cover the page rely on the root layout's spacer as well.
 */
export function usePageUnderHomeIndicator(): boolean {
  const pageUrl = useValue(ui$.pageUrl)
  const headerPosition = useValue(settings$.headerPosition)
  const settingsModalOpen = useValue(ui$.settingsModalOpen)
  const feedModalOpen = useValue(ui$.feedModalOpen)
  const embedVideoId = useValue(ui$.embedVideoId)

  return (
    isIos &&
    pageUrl.startsWith('https://m.youtube.com/') &&
    headerPosition === 'top' &&
    !settingsModalOpen &&
    !feedModalOpen &&
    !embedVideoId
  )
}
