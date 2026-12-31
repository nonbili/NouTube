import '@/lib/i18n'
import './global.css'

import { StatusBar } from 'expo-status-bar'
import { settings$ } from '@/states/settings'
import { AppState, Appearance, View, useColorScheme } from 'react-native'
import NouTubeViewModule from '@/modules/nou-tube-view'
import { useObserveEffect, useValue } from '@legendapp/state/react'
import { Slot } from 'expo-router'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useEffect } from 'react'
import { ui$ } from '@/states/ui'
import { nIf } from '@/lib/utils'
import { resetSplitView } from '@/lib/split-view'
import { applyPalette, getDynamicPalette } from '@/lib/dynamic-palette'
import { dynamicPalette$ } from '@/lib/theme'
import { syncFeedNotificationTask } from '@/lib/feed-notifications'
import { useWindowControlsInsets } from '@/lib/hooks/useWindowControlsInsets'
import { usePageUnderHomeIndicator } from '@/lib/hooks/usePageUnderHomeIndicator'
import { useToolbarBesideWindowControls } from '@/lib/hooks/useToolbarBesideWindowControls'

function RootLayoutContent() {
  const feedsEnabled = useValue(settings$.feedsEnabled)
  const feedNotificationsEnabled = useValue(settings$.feedNotificationsEnabled)
  useEffect(() => {
    const reconcile = () => {
      void syncFeedNotificationTask().catch((error) =>
        console.error('Feed background task registration failed:', error),
      )
    }
    reconcile()
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') reconcile()
    })
    return () => subscription.remove()
  }, [feedsEnabled, feedNotificationsEnabled])

  useObserveEffect(settings$.theme, ({ value }) => {
    Appearance.setColorScheme?.(value ?? 'unspecified')
  })

  const dynamicColor = useValue(settings$.dynamicColor)
  useEffect(() => {
    const update = () => {
      const palette = dynamicColor ? getDynamicPalette() : null
      if (JSON.stringify(palette) !== JSON.stringify(dynamicPalette$.peek())) {
        dynamicPalette$.set(palette)
        applyPalette(palette)
      }
    }
    update()
    // The wallpaper may have changed while the app was in the background.
    const sub = AppState.addEventListener('change', (state) => state === 'active' && update())
    return () => sub.remove()
  }, [dynamicColor])

  useEffect(() => {
    return () => {
      ;(NouTubeViewModule as any).exit?.()
      // Android can destroy the activity and keep the process (and this JS
      // runtime) alive. Left set, the url would skip the launch logic on reopen
      // and play the last opened video again (#495).
      ui$.url.set('')
      resetSplitView()
    }
  }, [])

  const insets = useSafeAreaInsets()
  const colorScheme = useColorScheme()
  const isDark = colorScheme !== 'light'
  const pictureInPicture = useValue(ui$.pictureInPicture)
  const windowControls = useWindowControlsInsets()
  const headerHeight = useValue(ui$.headerHeight)
  // A toolbar beside the iPadOS window controls moves up so its center lines up
  // with theirs: the controls sit centered in the `top` band below the safe area.
  // Anything else (bottom or hideable toolbar) starts below them.
  const toolbarBesideControls = useToolbarBesideWindowControls()
  const topInset = toolbarBesideControls
    ? Math.max(0, insets.top - (windowControls.left > 0 ? Math.max(0, (headerHeight - windowControls.top) / 2) : 0))
    : insets.top + windowControls.top
  const pageUnderHomeIndicator = usePageUnderHomeIndicator()

  return (
    <View
      className={isDark ? 'flex-1 bg-zinc-800' : 'flex-1 bg-zinc-100'}
      style={{
        paddingLeft: pictureInPicture ? 0 : insets.left,
        paddingRight: pictureInPicture ? 0 : insets.right,
      }}
    >
      <StatusBar style={isDark ? 'light' : 'dark'} />
      {nIf(
        !pictureInPicture,
        <View className={isDark ? 'bg-zinc-800' : 'bg-zinc-100'} style={{ height: topInset, zIndex: 10 }} />,
      )}
      <Slot />
      {nIf(
        !pictureInPicture && !pageUnderHomeIndicator,
        <View className={isDark ? 'bg-zinc-800' : 'bg-zinc-100'} style={{ height: insets.bottom }} />,
      )}
    </View>
  )
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <RootLayoutContent />
    </SafeAreaProvider>
  )
}
