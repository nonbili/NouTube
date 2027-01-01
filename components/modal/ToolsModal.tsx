import { ActivityIndicator, Keyboard, Pressable, ScrollView, TextInput, View, useColorScheme } from 'react-native'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useValue } from '@legendapp/state/react'
import { ui$ } from '@/states/ui'
import { settings$ } from '@/states/settings'
import { BaseModal } from './BaseModal'
import { NouText } from '../NouText'
import { NouButton } from '../button/NouButton'
import { NouSwitch } from '../switch/NouSwitch'
import { mainClient } from '@/lib/main-client'
import { downloads$, failDownload } from '@/states/downloads'
import { t } from 'i18next'
import type { FormatOption } from '@/lib/main-client'
import { findPinnedFormats, togglePinnedFormat } from '@/lib/download-format'
import { extractUrl, getPastedVideoUrl } from '@/lib/download-url'
import { getVideoTitle, listFormats, parseVideoId } from '@/lib/list-formats'
import { describeDownloadError } from '@/lib/download-error'
import { isAndroid, isIos, isWeb, nIf } from '@/lib/utils'
import * as Clipboard from 'expo-clipboard'
import * as Sharing from 'expo-sharing'
import MaterialIcons from '@react-native-vector-icons/material-icons'
import { useTwColor } from '@/lib/theme'

type Phase = 'idle' | 'loading' | 'choosing' | 'error'

export const ToolsModal = () => {
  const tw = useTwColor()
  const toolsModalOpen = useValue(ui$.toolsModalOpen)
  const toolsModalUrl = useValue(ui$.toolsModalUrl)
  const isOpen = toolsModalOpen || !!toolsModalUrl
  const downloadPath = useValue(settings$.downloadPath)
  const useCookies = useValue(settings$.downloadUseCookies)
  const downloadPresets = useValue(settings$.downloadPresets)
  const [url, setUrl] = useState('')
  const [resolvedDownloadsPath, setResolvedDownloadsPath] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  const [formats, setFormats] = useState<FormatOption[]>([])
  const [parsedTitle, setParsedTitle] = useState('')
  const [loadedUrl, setLoadedUrl] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [pasteError, setPasteError] = useState('')
  const [folderError, setFolderError] = useState('')
  const [isPickingFolder, setIsPickingFolder] = useState(false)
  const [showAllFormats, setShowAllFormats] = useState(false)
  // null follows the default: collapsed, unless YouTube asks for a signed-in session.
  const [settingsExpanded, setSettingsExpanded] = useState<boolean | null>(null)
  const activeDownloads = useValue(downloads$)
  // Identifies the latest format request, the same URL can be requested again while loading.
  const requestIdRef = useRef(0)
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const contentRef = useRef<React.ComponentRef<typeof View>>(null)
  const historyRef = useRef<React.ComponentRef<typeof View>>(null)
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null)
  const isDark = useColorScheme() !== 'light'
  const effectiveDownloadPath = downloadPath || resolvedDownloadsPath
  const downloadFolderLabel = (() => {
    if (!isAndroid || !effectiveDownloadPath.startsWith('content://')) return effectiveDownloadPath
    try {
      // Tree document ids look like "primary:Music/Sub", drop the storage volume part.
      const docId = decodeURIComponent(effectiveDownloadPath.split('/tree/')[1]?.split('/')[0] || '')
      return docId.slice(docId.indexOf(':') + 1) || docId || effectiveDownloadPath
    } catch {
      return effectiveDownloadPath
    }
  })()

  const onClose = () => {
    ui$.toolsModalOpen.set(false)
    ui$.toolsModalUrl.set('')
  }

  const loadFormats = useCallback((targetUrl: string) => {
    const requestId = ++requestIdRef.current
    setUrl(targetUrl)
    setPasteError('')
    setSettingsExpanded(null)
    setPhase('loading')
    setFormats([])
    setShowAllFormats(false)
    setParsedTitle('')
    setLoadedUrl('')
    setErrorMsg('')
    listFormats(targetUrl, settings$.downloadUseCookies.peek())
      .then((result) => {
        if (requestIdRef.current !== requestId) return
        setFormats(result.formats)
        setParsedTitle(result.title)
        setLoadedUrl(targetUrl)
        setPhase('choosing')
      })
      .catch((err: any) => {
        if (requestIdRef.current !== requestId) return
        const message = err?.message || ''
        const { messageKey } = describeDownloadError(message, isIos)
        // That one tells to pick another format, and there is no list to pick from.
        const isKnown = !!messageKey && messageKey !== 'modals.downloadErrorFormat'
        setErrorMsg(isKnown ? t(messageKey) : message || t('modals.failedToLoadFormats'))
        setPhase('error')
      })
  }, [])

  // Shows a URL without loading it, dropping the previous video and any request still in flight.
  const resetUrl = useCallback((nextUrl: string) => {
    requestIdRef.current++
    setUrl(nextUrl)
    setPasteError('')
    setPhase('idle')
    setFormats([])
    setParsedTitle('')
    setLoadedUrl('')
    setErrorMsg('')
  }, [])

  const loadTitle = useCallback((targetUrl: string) => {
    const requestId = requestIdRef.current
    getVideoTitle(targetUrl).then((title) => {
      if (!title) return
      // The download may have been started before the title arrived.
      const entry = downloads$[targetUrl]
      if (entry.peek()?.title === targetUrl) entry.title.set(title)
      if (requestIdRef.current === requestId) setParsedTitle(title)
    })
  }, [])

  const submitUrl = useCallback(
    (nextUrl: string) => {
      scrollRef.current?.scrollTo({ y: 0, animated: false })
      if (isIos) {
        // Page URLs carry tracking parameters that push the video id out of the input.
        const videoId = parseVideoId(nextUrl)
        const shortUrl = videoId ? `https://youtu.be/${videoId}` : nextUrl
        loadFormats(shortUrl)
        loadTitle(shortUrl)
      } else {
        loadFormats(nextUrl)
      }
    },
    [loadFormats, loadTitle],
  )

  useEffect(() => {
    mainClient.getDownloadsPath().then(setResolvedDownloadsPath)
  }, [])

  useEffect(() => {
    if (!isOpen) return
    setSettingsExpanded(null)
    if (ui$.toolsModalUrl.peek()) return
    resetUrl('')
    // On mobile this would raise the keyboard over the Paste button.
    if (isWeb) inputRef.current?.focus()
  }, [isOpen, resetUrl])

  // The requested URL is consumed, so asking for the same one again later still loads it.
  useEffect(() => {
    if (!toolsModalUrl) return
    submitUrl(toolsModalUrl)
    ui$.toolsModalOpen.set(true)
    ui$.toolsModalUrl.set('')
  }, [toolsModalUrl, submitUrl])

  const onChangeUrl = (value: string) => {
    const pastedUrl = getPastedVideoUrl(url, value)
    if (pastedUrl) {
      Keyboard.dismiss()
      submitUrl(pastedUrl)
    } else {
      resetUrl(value)
    }
  }

  const onPasteUrl = async () => {
    // Reading can be refused by the system, which leaves nothing to paste either.
    const pastedUrl = extractUrl(await Clipboard.getStringAsync().catch(() => ''))
    if (!pastedUrl) {
      setPasteError(t('modals.noUrlInClipboard'))
      return
    }
    Keyboard.dismiss()
    submitUrl(pastedUrl)
  }

  const clearDownloadEntry = (dUrl: string) => {
    downloads$[dUrl].delete()
  }

  const openSavedFile = (savedPath: string) => {
    const open = isIos
      ? Sharing.shareAsync(`file://${savedPath.split('/').map(encodeURIComponent).join('/')}`, { UTI: 'public.mpeg-4' })
      : mainClient.openFile(savedPath)
    Promise.resolve(open).catch((err: any) => {
      console.error('failed to open file', err)
    })
  }

  // The format list stays up after a download starts, so another format of the same video can
  // be grabbed without resolving the URL again.
  const handleDownload = (formatId: string) => {
    const targetUrl = loadedUrl || url.trim()
    downloads$[targetUrl].set({
      url: targetUrl,
      title: parsedTitle || targetUrl,
      phase: 'downloading',
      progress: 0,
      progressLine: '',
      errorMsg: '',
      savedPath: '',
      folderLabel: downloadPath ? downloadFolderLabel : '',
    })

    // The progress card of the current video leads the content, which is off screen when a format
    // further down was picked.
    scrollRef.current?.scrollTo({ y: 0, animated: true })

    mainClient.downloadVideo(targetUrl, formatId, effectiveDownloadPath, !isIos && useCookies).catch((err) => {
      // Setup and bridge failures can reject before any progress event arrives.
      // Keep a more detailed error already reported by the downloader.
      failDownload(targetUrl, err instanceof Error ? err.message : t('modals.downloadFailed'))
    })
  }

  if (!isOpen) return null

  const hasAdvancedFormats = formats.some((opt) => opt.advanced)
  const presets = Array.isArray(downloadPresets) ? downloadPresets : []
  const pinnedFormats = findPinnedFormats(formats, presets)
  const pinnedByFormatId = new Map(pinnedFormats.map((pinned) => [pinned.format.formatId, pinned]))
  const listedFormats = showAllFormats ? formats : formats.filter((opt) => !opt.advanced)
  // Pinned formats lead the list even when they are extra formats, so pins remove the need to
  // expand the list at all.
  const visibleFormats = [
    ...pinnedFormats.map((pinned) => pinned.format),
    ...listedFormats.filter((opt) => !pinnedByFormatId.has(opt.formatId)),
  ]

  // Downloads are tracked per URL, so a second format of the same video would take over the
  // progress of the running one — one at a time per video.
  const isDownloadingCurrent = activeDownloads[loadedUrl]?.phase === 'downloading'

  const togglePin = (opt: FormatOption) => {
    settings$.downloadPresets.set(togglePinnedFormat(presets, opt, pinnedByFormatId.get(opt.formatId)))
  }

  // The current video's download stays on top, next to its formats, the others go to the history.
  const currentUrl = url.trim()
  const currentDownload = activeDownloads[currentUrl]
  const historyUrls = Object.keys(activeDownloads)
    .filter((dUrl) => dUrl !== currentUrl)
    .reverse()
  const getProgressValue = (value: number) => Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0))

  // The current video's own card is at the top already, these are the ones further down.
  const runningProgress = historyUrls
    .filter((dUrl) => activeDownloads[dUrl].phase === 'downloading')
    .map((dUrl) => getProgressValue(activeDownloads[dUrl].progress))
  const runningCount = runningProgress.length
  const averageProgress = runningCount ? Math.floor(runningProgress.reduce((a, b) => a + b, 0) / runningCount) : 0

  const scrollToHistory = () => {
    // Measured on demand: on the web onLayout does not report a section that only moved.
    contentRef.current?.measureInWindow((_x, contentY) => {
      historyRef.current?.measureInWindow((_hx, historyY) => {
        scrollRef.current?.scrollTo({ y: Math.max(0, historyY - contentY - 12), animated: true })
      })
    })
  }

  const signInError = t('modals.downloadErrorSignIn')
  const needsSignIn =
    (phase === 'error' && errorMsg === signInError) ||
    (currentDownload?.phase === 'error' && currentDownload.errorMsg === signInError)
  const showSettings = settingsExpanded ?? needsSignIn
  const folderName = downloadPath && downloadFolderLabel.split(/[\\/]/).filter(Boolean).pop()

  const renderDownload = (dUrl: string) => {
    const d = activeDownloads[dUrl]
    return (
      <View
        key={dUrl}
        className={
          d.phase === 'done'
            ? 'rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900 p-4 gap-2'
            : d.phase === 'error'
              ? 'rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4 gap-2'
              : 'rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/70 dark:bg-sky-950/30 p-4 gap-2'
        }
      >
        <View className="flex-row items-start justify-between gap-3">
          <Pressable
            className="flex-1 gap-1"
            disabled={d.phase !== 'done' || !d.savedPath}
            onPress={() => openSavedFile(d.savedPath)}
          >
            <NouText className="text-sm font-semibold text-zinc-900 dark:text-zinc-100" numberOfLines={2}>
              {d.title || dUrl}
            </NouText>
          </Pressable>
          {nIf(
            d.phase === 'error',
            <MaterialIcons name="error-outline" size={18} color={isDark ? '#f87171' : '#dc2626'} />,
          )}
          {nIf(
            d.phase === 'downloading',
            <ActivityIndicator size="small" color={isDark ? tw('sky-300') : tw('sky-600')} />,
          )}
        </View>
        {d.phase === 'downloading' && (
          <View className="h-2 overflow-hidden rounded-full bg-sky-100 dark:bg-sky-950">
            <View
              className="h-full rounded-full bg-sky-500 dark:bg-sky-400"
              style={{ width: `${Math.max(2, getProgressValue(d.progress))}%` }}
            />
          </View>
        )}
        {d.phase === 'downloading' && (
          <NouText className="text-sm text-sky-700 dark:text-sky-200 font-mono" numberOfLines={2}>
            {d.progressLine || t('modals.starting')}
          </NouText>
        )}
        {nIf(
          d.phase === 'downloading',
          <View className="flex-row justify-end">
            <Pressable
              onPress={() => {
                mainClient.cancelDownload(dUrl)
                clearDownloadEntry(dUrl)
              }}
              accessibilityRole="button"
              className="bg-zinc-200 dark:bg-zinc-800 px-3 py-1.5 rounded-lg active:bg-zinc-300 dark:active:bg-zinc-700"
            >
              <NouText className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">{t('buttons.cancel')}</NouText>
            </Pressable>
          </View>,
        )}
        {d.phase === 'done' && (
          <View className="gap-2">
            <View className="mt-1 flex-row items-center gap-2">
              <View className="flex-1 shrink flex-row items-center gap-2 mr-auto">
                <MaterialIcons name="check-circle" size={18} color={isDark ? '#86efac' : '#16a34a'} />
                <NouText className="flex-1 text-xs text-zinc-500 dark:text-zinc-400" numberOfLines={2}>
                  {isAndroid
                    ? t('modals.savedToFolder', { folder: d.folderLabel || t('modals.downloadsFolder') })
                    : isIos
                      ? t('modals.savedToFilesApp')
                      : t('modals.downloadComplete')}
                </NouText>
              </View>
              {!!d.savedPath && (
                <Pressable
                  onPress={() => openSavedFile(d.savedPath)}
                  className="bg-zinc-200 dark:bg-zinc-800 px-3 py-1.5 rounded-lg active:bg-zinc-300 dark:active:bg-zinc-700"
                >
                  <NouText className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                    {isIos ? t('menus.share') : t('buttons.open')}
                  </NouText>
                </Pressable>
              )}
              {nIf(!!d.savedPath && !isAndroid && !isIos,
                <Pressable
                  onPress={() => mainClient.openFolder(d.savedPath)}
                  className="bg-zinc-200 dark:bg-zinc-800 px-3 py-1.5 rounded-lg active:bg-zinc-300 dark:active:bg-zinc-700"
                >
                  <NouText className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                    {t('buttons.show')}
                  </NouText>
                </Pressable>,
              )}
              <Pressable
                onPress={() => {
                  clearDownloadEntry(dUrl)
                }}
                className="bg-zinc-200 dark:bg-zinc-800 px-3 py-1.5 rounded-lg active:bg-zinc-300 dark:active:bg-zinc-700"
              >
                <NouText className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  {t('buttons.clear')}
                </NouText>
              </Pressable>
            </View>
          </View>
        )}
        {d.phase === 'error' && (
          <View className="gap-2">
            <NouText className="text-sm text-red-700 dark:text-red-300 font-medium">
              {d.errorMsg || t('modals.downloadFailed')}
            </NouText>
            <View className="flex-row justify-end mt-1">
              <Pressable
                onPress={() => {
                  clearDownloadEntry(dUrl)
                }}
                className="bg-zinc-200 dark:bg-zinc-800 px-3 py-1.5 rounded-lg active:bg-zinc-300 dark:active:bg-zinc-700"
              >
                <NouText className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  {t('buttons.clear')}
                </NouText>
              </Pressable>
            </View>
          </View>
        )}
      </View>
    )
  }

  return (
    <BaseModal onClose={onClose}>
      {/* Outside the scroll view, so the next URL can be pasted from anywhere in the list. */}
      <View className="gap-3 border-b border-zinc-200 dark:border-zinc-800 px-5 pt-5 pb-4">
        <NouText className="text-lg font-semibold">{t('modals.downloadVideo', 'Download video')}</NouText>
        <View className="flex-row items-center gap-2">
          <View className="flex-1 flex-row items-center rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900">
            <TextInput
              ref={inputRef}
              className="flex-1 min-w-0 p-2 text-sm text-zinc-900 dark:text-zinc-100"
              value={url}
              onChangeText={onChangeUrl}
              onSubmitEditing={() => {
                if (currentUrl) submitUrl(currentUrl)
              }}
              accessibilityLabel="URL"
              autoCapitalize="none"
              autoCorrect={false}
              inputMode="url"
              // By default iOS wraps after the "?" and hides the video id.
              lineBreakModeIOS="middle"
              selectTextOnFocus
              returnKeyType="go"
              placeholder="https://www.youtube.com/watch?v=..."
              placeholderTextColor={isDark ? tw('zinc-500') : tw('zinc-400')}
            />
            {nIf(
              !!url,
              <Pressable
                onPress={() => {
                  resetUrl('')
                  inputRef.current?.focus()
                }}
                accessibilityRole="button"
                accessibilityLabel={t('buttons.clear')}
                hitSlop={8}
                className="p-2 rounded active:bg-zinc-200 dark:active:bg-zinc-800"
              >
                <MaterialIcons name="close" size={18} color={isDark ? tw('zinc-400') : tw('zinc-500')} />
              </Pressable>,
            )}
          </View>
          <NouButton variant="soft" className="px-4" onPress={onPasteUrl}>
            {t('buttons.paste')}
          </NouButton>
        </View>
        {nIf(!!pasteError, <NouText className="text-sm text-red-500 dark:text-red-400">{pasteError}</NouText>)}
        {nIf(
          runningCount > 0,
          <Pressable
            onPress={scrollToHistory}
            accessibilityRole="button"
            className="flex-row items-center gap-2 rounded py-1 active:bg-zinc-200 dark:active:bg-zinc-800"
          >
            <ActivityIndicator size="small" color={isDark ? tw('sky-300') : tw('sky-600')} />
            <NouText className="flex-1 text-sm text-sky-700 dark:text-sky-200">
              {t('modals.downloadingCount', { count: runningCount, progress: averageProgress })}
            </NouText>
            <MaterialIcons name="expand-more" size={18} color={isDark ? tw('sky-300') : tw('sky-600')} />
          </Pressable>,
        )}
      </View>
      <ScrollView
        ref={scrollRef}
        className="flex-1"
        keyboardShouldPersistTaps="handled"
      >
        <View ref={contentRef} className="p-5 gap-4">
          {nIf(!!currentDownload, currentDownload ? renderDownload(currentUrl) : null)}

          {nIf(
            phase === 'error',
            <NouText className="text-sm text-red-500 dark:text-red-400">{errorMsg}</NouText>,
          )}

          {nIf(
            !isIos,
            <View className="gap-3">
              <Pressable
                onPress={() => setSettingsExpanded(!showSettings)}
                accessibilityRole="button"
                accessibilityState={{ expanded: showSettings }}
                className="flex-row items-center gap-2 rounded py-1 active:bg-zinc-200 dark:active:bg-zinc-800"
              >
                <MaterialIcons name="folder-open" size={18} color={isDark ? tw('zinc-400') : tw('zinc-500')} />
                <NouText className="flex-1 text-sm text-zinc-600 dark:text-zinc-400" numberOfLines={1}>
                  {`${folderName || t('modals.downloadsFolder')} · ${useCookies ? t('modals.cookiesOn') : t('modals.cookiesOff')}`}
                </NouText>
                <MaterialIcons
                  name={showSettings ? 'expand-less' : 'expand-more'}
                  size={18}
                  color={isDark ? tw('zinc-400') : tw('zinc-500')}
                />
              </Pressable>
              {nIf(
                showSettings,
                <View className="gap-4">
                  <View className="gap-1">
                    <NouText className="text-sm font-semibold text-zinc-500 dark:text-zinc-400">{t('modals.folder')}</NouText>
                    <Pressable
                      className="flex-row items-center gap-2 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 active:bg-zinc-100 dark:active:bg-zinc-800"
                      disabled={isPickingFolder}
                      onPress={async () => {
                        setFolderError('')
                        setIsPickingFolder(true)
                        try {
                          const picked = await mainClient.selectFolder()
                          if (picked) settings$.downloadPath.set(picked)
                        } catch {
                          setFolderError(t('modals.failedToSelectFolder'))
                        } finally {
                          setIsPickingFolder(false)
                        }
                      }}
                    >
                      <NouText className="flex-1 text-sm text-zinc-700 dark:text-zinc-300" numberOfLines={1}>
                        {downloadFolderLabel || t('modals.downloadsFolder')}
                      </NouText>
                      <NouText className="text-xs text-zinc-400 dark:text-zinc-500">{t('buttons.browse')}</NouText>
                    </Pressable>
                    {nIf(isAndroid && !!downloadPath,
                      <Pressable className="self-start py-1" onPress={() => {
                        settings$.downloadPath.set('')
                        setFolderError('')
                      }}>
                        <NouText className="text-sm font-semibold text-indigo-600 dark:text-indigo-400">
                          {t('modals.useDownloadsFolder')}
                        </NouText>
                      </Pressable>,
                    )}
                    {nIf(!!folderError,
                      <NouText className="text-sm text-red-500">{folderError}</NouText>,
                    )}
                  </View>
                  <View className="gap-1">
                    <NouSwitch
                      label={t('modals.downloadUseCookies')}
                      value={useCookies}
                      onPress={() => settings$.downloadUseCookies.set(!settings$.downloadUseCookies.peek())}
                    />
                    <NouText className="text-xs text-zinc-500 dark:text-zinc-400">
                      {t('modals.downloadUseCookiesHint')}
                    </NouText>
                  </View>
                </View>,
              )}
            </View>,
          )}

          {nIf(
            isIos && !!currentUrl,
            <View className="gap-1">
              {/* The card of a started download has the title already. */}
              {nIf(
                !!parsedTitle && !currentDownload,
                <NouText className="text-base font-semibold" numberOfLines={3}>
                  {parsedTitle}
                </NouText>,
              )}
              <NouText className="text-xs text-zinc-500 dark:text-zinc-400">{t('modals.downloadIosHint')}</NouText>
            </View>,
          )}

          {nIf(
            phase === 'idle' || phase === 'error',
            <View className="flex-row justify-end">
              <NouButton disabled={!url.trim()} onPress={() => submitUrl(currentUrl)}>
                {phase === 'error' ? t('buttons.retry') : t('buttons.next')}
              </NouButton>
            </View>,
          )}

          {phase === 'loading' && <ActivityIndicator color={isDark ? 'white' : tw('zinc-700')} />}

          {phase === 'choosing' && (
            <View className="gap-3">
              {nIf(
                !!parsedTitle && !isIos,
                <NouText className="text-sm font-medium text-zinc-600 dark:text-zinc-400 italic px-1">
                  {parsedTitle}
                </NouText>,
              )}
              {visibleFormats.map((opt) => {
                const isPinned = pinnedByFormatId.has(opt.formatId)
                return (
                  <View
                    key={opt.formatId}
                    className={
                      isPinned
                        ? 'rounded-xl border border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/40 p-4 gap-3'
                        : 'rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 p-4 gap-3'
                    }
                  >
                    <View className="flex-row items-center gap-3">
                      <View className="flex-1 gap-1">
                        <View className="flex-row items-center gap-2">
                          <NouText className="font-semibold">{opt.label}</NouText>
                          {nIf(
                            isPinned,
                            <NouText className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                              {t('modals.pinnedFormat')}
                            </NouText>,
                          )}
                        </View>
                        <NouText className="text-sm text-zinc-500 dark:text-zinc-400">{opt.description}</NouText>
                      </View>
                      <Pressable
                        onPress={() => togglePin(opt)}
                        accessibilityLabel={isPinned ? t('modals.unpinFormat') : t('modals.pinFormat')}
                        className="h-11 w-11 items-center justify-center rounded-full active:bg-zinc-200 dark:active:bg-zinc-800"
                      >
                        <MaterialIcons
                          name="push-pin"
                          size={20}
                          color={isPinned ? (isDark ? tw('indigo-400') : tw('indigo-600')) : isDark ? tw('zinc-500') : tw('zinc-400')}
                        />
                      </Pressable>
                      <Pressable
                        disabled={isDownloadingCurrent}
                        onPress={() => handleDownload(opt.formatId)}
                        className={
                          isDownloadingCurrent
                            ? 'h-11 w-11 items-center justify-center rounded-full bg-zinc-300 dark:bg-zinc-700'
                            : 'h-11 w-11 items-center justify-center rounded-full bg-indigo-600 dark:bg-indigo-500 active:bg-indigo-700 dark:active:bg-indigo-400'
                        }
                      >
                        <MaterialIcons name="download" size={20} color="#fff" />
                      </Pressable>
                    </View>
                  </View>
                )
              })}
              {nIf(
                hasAdvancedFormats,
                <Pressable
                  onPress={() => setShowAllFormats(!showAllFormats)}
                  className="flex-row items-center justify-center gap-1 rounded-lg py-2 active:bg-zinc-200 dark:active:bg-zinc-800"
                >
                  <NouText className="text-sm font-semibold text-indigo-600 dark:text-indigo-400">
                    {showAllFormats ? t('modals.showFewerFormats') : t('modals.showAllFormats')}
                  </NouText>
                  <MaterialIcons
                    name={showAllFormats ? 'expand-less' : 'expand-more'}
                    size={18}
                    color={isDark ? tw('indigo-400') : tw('indigo-600')}
                  />
                </Pressable>,
              )}
            </View>
          )}

          {nIf(
            historyUrls.length > 0,
            <View ref={historyRef} className="gap-4">
              <View className="flex-row items-center justify-between gap-3">
                <NouText className="flex-1 text-sm font-bold uppercase tracking-widest text-zinc-500">
                  {t('modals.downloadHistory')}
                </NouText>
                <Pressable
                  onPress={() => {
                    for (const dUrl of historyUrls) {
                      if (activeDownloads[dUrl]?.phase !== 'downloading') {
                        clearDownloadEntry(dUrl)
                      }
                    }
                  }}
                  className="shrink-0 px-3 py-2 rounded-md active:bg-zinc-200 dark:active:bg-zinc-800"
                >
                  <NouText className="text-sm text-zinc-500 font-medium">{t('buttons.clearAll')}</NouText>
                </Pressable>
              </View>
              {historyUrls.map(renderDownload)}
            </View>,
          )}
        </View>
      </ScrollView>
    </BaseModal>
  )
}
