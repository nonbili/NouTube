export type WindowControlsInsets = { top: number; left: number; right: number }

const zero: WindowControlsInsets = { top: 0, left: 0, right: 0 }

/** Window controls only overlap app content on iPadOS. */
export function useWindowControlsInsets(): WindowControlsInsets {
  return zero
}
