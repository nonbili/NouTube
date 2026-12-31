const OPENING_CLICK_MS = 500
const LOADING_CLASS = '_nou_list_loading'

type SortMenu = HTMLElement & {
  noCancelOnOutsideClick: boolean
  scrollAction: 'lock' | 'none'
  close: () => void
}

// YouTube Music's sort menu opens on touchend, then takes the click of that same
// touch for one outside of it and closes. Once open, it stays open after a pick
// and blocks scrolling.
export function installSortMenu() {
  document.addEventListener('yt-popup-opened', (event) => {
    const chip = event.target as HTMLElement
    if (chip.localName !== 'ytmusic-chip-cloud-chip-renderer') {
      return
    }
    const popup = (event as CustomEvent<HTMLElement>).detail
    const menu = popup.closest<SortMenu>('tp-yt-iron-dropdown')
    const chipRow = chip.closest<HTMLElement>('ytmusic-chip-cloud-renderer')
    if (menu && chipRow) {
      handleOpenMenu(menu, chipRow)
    }
  })

  // Sent when the new list arrives, and also when loading it fails.
  document.addEventListener('yt-action', (event) => {
    const { actionName } = (event as CustomEvent<{ actionName: string }>).detail
    if (actionName === 'ytmusic-section-list-content-reload-action') {
      document.querySelector(`.${LOADING_CLASS}`)?.classList.remove(LOADING_CLASS)
    }
  })
}

function handleOpenMenu(menu: SortMenu, chipRow: HTMLElement) {
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }

  menu.noCancelOnOutsideClick = true
  const openingClickTimer = setTimeout(() => {
    menu.noCancelOnOutsideClick = false
  }, OPENING_CLICK_MS)

  const closeOnPick = (event: Event) => {
    const item = (event.target as HTMLElement).closest('ytmusic-menu-navigation-item-renderer')
    if (item) {
      chipRow.classList.add(LOADING_CLASS)
      setTimeout(() => menu.close())
    }
  }
  menu.addEventListener('tap', closeOnPick, options)

  const closeOnScroll = (event: Event) => {
    if (!menu.contains(event.target as Node)) {
      menu.close()
    }
  }
  menu.scrollAction = 'none'
  document.addEventListener('touchmove', closeOnScroll, options)
  document.addEventListener('wheel', closeOnScroll, options)

  // Other menus reuse the same element.
  const restore = () => {
    clearTimeout(openingClickTimer)
    menu.noCancelOnOutsideClick = false
    menu.scrollAction = 'lock'
    controller.abort()
  }
  menu.addEventListener('iron-overlay-closed', restore, { once: true })
}
