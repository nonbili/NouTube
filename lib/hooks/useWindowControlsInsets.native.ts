import { useEffect, useState } from 'react'
import NouTubeViewModule from '@/modules/nou-tube-view'
import { isIos } from '@/lib/utils'

export type WindowControlsInsets = { top: number; left: number; right: number }

const zero: WindowControlsInsets = { top: 0, left: 0, right: 0 }

type WindowControlsNativeModule = {
  getWindowControlsInsets?: () => Promise<WindowControlsInsets>
  addListener?: (eventName: string, listener: (payload: any) => void) => { remove?: () => void }
}

/**
 * How far the app chrome has to move to clear the close/minimize/zoom controls
 * iPadOS 26 draws over the top-left corner of a resizable window. `left` clears
 * them sideways, `top` clears them downwards; use one or the other. Zero in full
 * screen and on other platforms.
 */
export function useWindowControlsInsets(): WindowControlsInsets {
  const [insets, setInsets] = useState(zero)
  useEffect(() => {
    const nativeModule = NouTubeViewModule as WindowControlsNativeModule
    if (!isIos || typeof nativeModule.getWindowControlsInsets !== 'function') return
    let active = true
    const update = (value: Partial<WindowControlsInsets> | null | undefined) => {
      if (!active) return
      const next = { top: value?.top ?? 0, left: value?.left ?? 0, right: value?.right ?? 0 }
      setInsets((prev) => (prev.top === next.top && prev.left === next.left && prev.right === next.right ? prev : next))
    }
    const subscription = nativeModule.addListener?.('windowControls', update)
    nativeModule.getWindowControlsInsets().then(update, (error) => console.error(error))
    return () => {
      active = false
      subscription?.remove?.()
    }
  }, [])
  return insets
}
