import type { TwColor } from './tw-colors'

// Resolve with tw() from useTwColor so system dynamic colors remain supported.
export const colors = {
  text: 'slate-100',
  bg: 'slate-950',
  icon: 'slate-100',
  underlay: 'slate-700',
  iconLight: 'slate-700',
  iconLightStrong: 'slate-950',
  iconMutedLight: 'slate-600',
  iconMutedDark: 'slate-300',
  iconSubtle: 'slate-400',
} satisfies Record<string, TwColor>
