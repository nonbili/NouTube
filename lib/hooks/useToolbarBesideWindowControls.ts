import { useValue } from '@legendapp/state/react'
import { isAndroid } from '@/lib/utils'
import { settings$ } from '@/states/settings'

/**
 * True when the toolbar sits next to the iPadOS window controls: a top toolbar
 * that is always shown. NouHeader then pads the bar clear of them, and the root
 * layout lines the bar up with them. A toolbar that can hide would leave the page
 * under the controls once it is gone, so it stays below them like the bottom
 * toolbar.
 */
export function useToolbarBesideWindowControls(): boolean {
  const headerPosition = useValue(settings$.headerPosition)
  const autoHideHeader = useValue(settings$.autoHideHeader)
  const hideToolbarWhenScrolled = useValue(settings$.hideToolbarWhenScrolled)
  const doubleTapToToggleHeader = useValue(settings$.doubleTapToToggleHeader)
  const hideableHeader = autoHideHeader || hideToolbarWhenScrolled || (isAndroid && doubleTapToToggleHeader)
  return headerPosition === 'top' && !hideableHeader
}
