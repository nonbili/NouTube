import { useEffect, useState } from 'react'
import { Alert, useColorScheme, View } from 'react-native'
import MaterialIcons from '@react-native-vector-icons/material-icons'
import { NouText } from '../NouText'
import { Image } from 'expo-image'
import { useValue } from '@legendapp/state/react'
import { auth$ } from '@/states/auth'
import { isIos, isWeb, nIf } from '@/lib/utils'
import { openDeleteAccount, signOut } from '@/lib/supabase/auth'
import { prepareIosPurchase } from '@/lib/query'
import { deliverIosTransaction, IOS_SYNC_PRODUCT_ID } from '@/lib/ios-billing'
import { useMe } from '@/lib/hooks/useMe'
import NouBilling from '@/modules/nou-billing'
import { NouLink } from '../link/NouLink'
import { NouMenu } from '../menu/NouMenu'
import { capitalize } from 'es-toolkit'
import { t } from 'i18next'
import { MaterialButton } from '../button/IconButtons'
import { NouButton } from '../button/NouButton'
import { useTwColor } from '@/lib/theme'
import { accountChoice$ } from '@/lib/supabase/sync/session'
import type { AccountChoice } from '@/lib/supabase/sync/account'
import { settingsSyncer } from '@/lib/supabase/sync/settings'
import { userStylesSyncer } from '@/lib/supabase/sync/user-styles'
import { chooseAccountData } from '@/lib/hooks/useAccountChoicePrompt'
import { syncMeta$ } from '@/states/sync-meta'
import { saveFile } from '@/lib/file'
import { settingsBackupFilename } from '@/lib/settings-transfer'

const surfaceCls =
  'overflow-hidden rounded-[24px] bg-white dark:bg-zinc-900'
const sectionLabelCls = 'mb-2 px-1 text-[11px] uppercase tracking-[0.18em] text-zinc-600 dark:text-zinc-500'
const TERMS_OF_USE_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/'
const PRIVACY_POLICY_URL = 'https://inks.page/p/privacy'

type BusyAction = 'buy' | 'restore' | 'manage'

// What a merge took the other device's side of, with what this device had kept to put back.
const mergeBackups = [
  { key: 'settings', syncer: settingsSyncer, label: () => t('sync.backupSettings') },
  { key: 'userStyles', syncer: userStylesSyncer, label: () => t('sync.backupUserStyles') },
] as const

const SettingsBadge: React.FC<{ label: string }> = ({ label }) => {
  return (
    <View className="rounded-full border border-zinc-300 dark:border-zinc-700 bg-zinc-200 dark:bg-zinc-950 px-3 py-1">
      <NouText className="text-xs text-zinc-700 dark:text-zinc-300">{label}</NouText>
    </View>
  )
}

const getErrorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const SettingsModalTabSync = () => {
  const tw = useTwColor()
  const colorScheme = useColorScheme()
  const isDark = colorScheme !== 'light'
  const iconColor = isDark ? tw('zinc-300') : tw('slate-600')
  const { user, userEmail, plan, accessToken } = useValue(auth$)
  const { me } = useMe()
  const planLabel = plan ? capitalize(plan) : t('sync.freePlan')
  const subscribed = Boolean(me?.plan && me.plan !== 'free')
  const viaAppStore = me?.source === 'app_store'
  const [loadingProduct, setLoadingProduct] = useState(isIos)
  const [productPrice, setProductPrice] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null)
  const restoreConflict = actionError?.startsWith('This App Store subscription is already linked to')
  const needsAccountChoice = useValue(accountChoice$)
  const switchBackup = useValue(syncMeta$.switchBackup)
  const [choosing, setChoosing] = useState<AccountChoice | null>(null)
  const backupTimes = {
    settings: useValue(syncMeta$.settings.backup.savedAt),
    userStyles: useValue(syncMeta$.userStyles.backup.savedAt),
  }
  const restorableBackups = mergeBackups.filter(({ key }) => backupTimes[key])

  const onAccountChoice = async (choice: AccountChoice) => {
    setChoosing(choice)
    try {
      await chooseAccountData(choice)
    } finally {
      setChoosing(null)
    }
  }

  const onExportSwitchBackup = async () => {
    if (!switchBackup) return
    try {
      // A fresh name each time: native saves refuse a file already in the cache.
      await saveFile(`NouTube_bookmarks_${Date.now()}.csv`, switchBackup.bookmarksCsv)
      await saveFile(settingsBackupFilename(), switchBackup.settingsJson)
    } catch (error) {
      setActionError(getErrorMessage(error))
    }
  }

  useEffect(() => {
    if (!isIos || !user) {
      return
    }

    let active = true
    NouBilling.getProducts([IOS_SYNC_PRODUCT_ID])
      .then((products) => {
        if (active) {
          setProductPrice(products[0]?.displayPrice)
        }
      })
      .catch((error) => {
        if (active) {
          setActionError(getErrorMessage(error))
        }
      })
      .finally(() => {
        if (active) {
          setLoadingProduct(false)
        }
      })
    return () => {
      active = false
    }
  }, [user])

  const iosStatusText = me?.ios?.expiresAt
    ? t('sync.expiresAt', {
        value: new Date(me.ios.expiresAt).toLocaleString(),
        interpolation: { escapeValue: false },
      })
    : null

  const withBusyAction = async (action: BusyAction, run: () => Promise<void>) => {
    setBusyAction(action)
    setActionError(undefined)
    setNotice(undefined)
    try {
      await run()
    } catch (error) {
      const message = getErrorMessage(error)
      if (message.includes('Purchase pending approval')) {
        // Ask to Buy: the approved transaction arrives via Transaction.updates.
        setNotice(t('sync.purchasePending'))
      } else if (!message.includes('Purchase cancelled')) {
        // StoreKit reports a dismissed payment sheet as an error.
        setActionError(message)
      }
    } finally {
      setBusyAction(null)
    }
  }

  // The subscription follows the NouTube account, not the Apple ID, so make
  // the account it binds to explicit before StoreKit takes over.
  const confirmAccountBinding = () =>
    new Promise<boolean>((resolve) => {
      Alert.alert(t('sync.purchaseTitle'), t('sync.purchaseConfirm', { email: userEmail || user?.email }), [
        { text: t('buttons.cancel'), style: 'cancel', onPress: () => resolve(false) },
        { text: t('buttons.confirm'), onPress: () => resolve(true) },
      ])
    })

  const onPurchase = () =>
    withBusyAction('buy', async () => {
      if (!(await confirmAccountBinding())) {
        return
      }
      const { appAccountToken } = await prepareIosPurchase()
      const transaction = await NouBilling.purchase(IOS_SYNC_PRODUCT_ID, appAccountToken)
      await deliverIosTransaction(transaction)
    })

  const onRestore = () =>
    withBusyAction('restore', async () => {
      if (!(await confirmAccountBinding())) {
        return
      }
      await prepareIosPurchase()
      const entitlements = await NouBilling.restore()
      const entitlement = entitlements.find((entry) => entry.productId === IOS_SYNC_PRODUCT_ID)
      if (!entitlement) {
        throw new Error(t('sync.noPurchaseToRestore'))
      }
      await deliverIosTransaction(entitlement)
    })

  const onManageSubscriptions = () =>
    withBusyAction('manage', async () => {
      await NouBilling.manageSubscriptions()
    })

  const onDeleteAccount = async () => {
    setActionError(undefined)
    try {
      await openDeleteAccount(accessToken)
    } catch (error) {
      setActionError(getErrorMessage(error))
    }
  }

  const accountMenuItems = [
    ...(isIos && viaAppStore && subscribed
      ? [
          {
            label: t('sync.manageIos'),
            icon: <MaterialIcons name="credit-card" size={18} color={iconColor} />,
            systemImage: 'creditcard',
            handler: () => void onManageSubscriptions(),
          },
        ]
      : []),
    ...(isIos
      ? [
          {
            label: t('sync.restore'),
            icon: <MaterialIcons name="restore" size={18} color={iconColor} />,
            systemImage: 'arrow.clockwise',
            handler: () => void onRestore(),
          },
        ]
      : []),
    {
      label: t('sync.deleteAccount'),
      icon: <MaterialIcons name="delete-outline" size={18} color={iconColor} />,
      systemImage: 'trash',
      handler: () => void onDeleteAccount(),
    },
    {
      label: t('buttons.signOut'),
      icon: <MaterialIcons name="logout" size={18} color={iconColor} />,
      systemImage: 'rectangle.portrait.and.arrow.right',
      handler: signOut,
    },
  ]

  if (!user) {
    return (
      <View className="gap-6">
        <View>
          <NouText className={sectionLabelCls}>{t('sync.label')}</NouText>
          <View className={surfaceCls}>
            <View className="px-5 py-5">
              <NouText className="text-lg font-semibold">{t('sync.label')}</NouText>
              <NouText className="mt-2 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('sync.hint')}</NouText>
              <View className="mt-5 items-start">
                {/* Link renders a Text, so style it directly: a View nested in
                    it gets clipped on iOS. */}
                <NouLink
                  className="overflow-hidden rounded-full bg-indigo-600 px-6 py-2 text-white dark:bg-indigo-500"
                  href="https://noutube.inks.page/auth/app"
                  target="_blank"
                >
                  {t('sync.login')}
                </NouLink>
              </View>
            </View>
          </View>
        </View>
      </View>
    )
  }

  return (
    <View className="gap-6">
      <View>
        <NouText className={sectionLabelCls}>{t('sync.label')}</NouText>
        <View className={surfaceCls}>
          <View className="flex-row items-center gap-3 px-4 py-4">
            <Image
              style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: tw('zinc-900') }}
              source={user.picture}
              contentFit="cover"
            />
            <View className="flex-1">
              <NouText className="font-medium">{userEmail || user.email}</NouText>
              <NouText className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                {t('sync.currentPlan')}: {planLabel}
              </NouText>
            </View>
            <NouMenu
              trigger={isWeb ? <MaterialButton name="more-vert" /> : isIos ? 'ellipsis' : 'filled.MoreVert'}
              items={accountMenuItems}
            />
          </View>
        </View>
      </View>

      {nIf(
        needsAccountChoice,
        <View>
          <NouText className={sectionLabelCls}>{t('sync.accountChoiceTitle')}</NouText>
          <View className={surfaceCls}>
            <View className="px-5 py-5">
              <NouText className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">
                {t('sync.accountChoiceMessage')}
              </NouText>
              <NouText className="mt-2 text-sm leading-6 text-zinc-600 dark:text-zinc-400">
                {t('sync.accountChoiceHint')}
              </NouText>
              <View className="mt-5 gap-3">
                <NouButton
                  loading={choosing === 'useAccount'}
                  disabled={Boolean(choosing)}
                  onPress={() => void onAccountChoice('useAccount')}
                >
                  {t('sync.accountChoiceUseAccount')}
                </NouButton>
                <NouButton
                  variant="outline"
                  loading={choosing === 'mergeDevice'}
                  disabled={Boolean(choosing)}
                  onPress={() => void onAccountChoice('mergeDevice')}
                >
                  {t('sync.accountChoiceMerge')}
                </NouButton>
              </View>
            </View>
          </View>
        </View>,
      )}

      <View>
        <NouText className={sectionLabelCls}>{t('sync.currentPlan')}</NouText>
        <View className={surfaceCls}>
          <View className="px-5 py-5">
            <View className="flex-row flex-wrap gap-2">
              <SettingsBadge label={planLabel} />
              {nIf(viaAppStore, <SettingsBadge label={t('sync.activeViaIos')} />)}
            </View>
            <NouText className="mt-4 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('sync.hint')}</NouText>
            {nIf(
              iosStatusText,
              <NouText className="mt-3 text-xs text-zinc-600 dark:text-zinc-500">{iosStatusText}</NouText>,
            )}
            {nIf(notice, <NouText className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">{notice}</NouText>)}
            {nIf(actionError, <NouText className="mt-3 text-sm text-red-500">{actionError}</NouText>)}
            {nIf(
              switchBackup && !needsAccountChoice,
              <View className="mt-3 gap-2">
                <NouButton variant="outline" onPress={() => void onExportSwitchBackup()}>
                  {t('sync.exportSwitchBackup')}
                </NouButton>
                <NouText className="text-xs text-zinc-600 dark:text-zinc-500">
                  {t('sync.exportSwitchBackupHint', {
                    date: new Date(switchBackup?.savedAt ?? 0).toLocaleString(),
                    interpolation: { escapeValue: false },
                  })}
                </NouText>
              </View>,
            )}
            {nIf(
              restorableBackups.length > 0,
              <View className="mt-4 gap-2">
                <NouText className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('sync.mergeBackupHint')}</NouText>
                {restorableBackups.map(({ key, syncer, label }) => (
                  <NouButton key={key} variant="outline" onPress={() => syncer.restoreBackup()}>
                    {t('sync.restoreMergeBackup', {
                      name: label(),
                      date: new Date(backupTimes[key]!).toLocaleString(),
                      interpolation: { escapeValue: false },
                    })}
                  </NouButton>
                ))}
              </View>,
            )}
            {nIf(
              restoreConflict,
              <View className="mt-3">
                <NouButton variant="outline" onPress={signOut}>
                  {t('sync.signOutSwitch')}
                </NouButton>
              </View>,
            )}
            {isIos ? (
              // App Review does not allow pointing iOS users at the web checkout.
              <View className="mt-5 gap-3">
                {nIf(
                  !subscribed,
                  <>
                    {nIf(
                      loadingProduct,
                      <NouText className="text-sm text-zinc-600 dark:text-zinc-400">{t('sync.priceLoading')}</NouText>,
                    )}
                    {nIf(
                      !loadingProduct && !productPrice,
                      <NouText className="text-sm text-zinc-600 dark:text-zinc-400">
                        {t('sync.productUnavailable')}
                      </NouText>,
                    )}
                    <NouButton
                      loading={busyAction === 'buy'}
                      disabled={loadingProduct || !productPrice || busyAction !== null}
                      onPress={() => void onPurchase()}
                    >
                      {productPrice ? `${t('sync.buy')} ${productPrice}` : t('sync.buy')}
                    </NouButton>
                  </>,
                )}
                {nIf(
                  busyAction === 'restore' || busyAction === 'manage',
                  <NouText className="text-sm text-zinc-600 dark:text-zinc-400">
                    {busyAction === 'manage' ? t('sync.manageIos') : t('sync.restore')}
                  </NouText>,
                )}
                <View className="gap-2 rounded-2xl border border-zinc-300 dark:border-zinc-800 bg-zinc-100/80 dark:bg-zinc-950/70 px-4 py-3">
                  <NouText className="text-xs leading-5 text-zinc-600 dark:text-zinc-400">
                    {t('sync.legalNotice')}
                  </NouText>
                  <View className="flex-row flex-wrap gap-3">
                    <NouLink href={TERMS_OF_USE_URL}>
                      <NouText className="text-xs text-zinc-900 dark:text-zinc-100 underline">
                        {t('sync.termsOfUse')}
                      </NouText>
                    </NouLink>
                    <NouLink href={PRIVACY_POLICY_URL}>
                      <NouText className="text-xs text-zinc-900 dark:text-zinc-100 underline">
                        {t('sync.privacyPolicy')}
                      </NouText>
                    </NouLink>
                  </View>
                </View>
              </View>
            ) : (
              <View className="mt-5">
                {viaAppStore ? (
                  <NouText className="text-sm text-zinc-600 dark:text-zinc-400">{t('sync.activeViaIos')}</NouText>
                ) : (
                  <NouLink href="https://noutube.inks.page/app">
                    <View className="items-center rounded-full border border-zinc-300 bg-zinc-100 px-5 py-2.5 dark:border-zinc-700 dark:bg-zinc-950">
                      <NouText className="text-sm text-zinc-900 dark:text-zinc-100">{t('sync.managePlan')}</NouText>
                    </View>
                  </NouLink>
                )}
              </View>
            )}
          </View>
        </View>
      </View>
    </View>
  )
}
