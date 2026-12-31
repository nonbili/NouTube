import { t } from 'i18next'

// Labels of the items content/menu.ts adds to YouTube's own video menu.
export type MenuLabels = { addToQueue: string; star: string; download: string }

export const getMenuLabels = (): MenuLabels => ({
  addToQueue: t('menus.addToQueue'),
  star: t('menus.star'),
  download: t('menus.download'),
})

export const menuLabelsScript = () => `window.NouTubeMenuLabels = ${JSON.stringify(getMenuLabels())};`
