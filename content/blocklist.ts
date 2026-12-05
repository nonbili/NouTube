import { createDefaultBlocklistSnapshot } from '../lib/blocklist'
import { itemMatches as matchesBlocklist, itemSelector } from './blocklist-match'
import { noutubeBlocklistEvent } from './noutube'

const blockedClass = '_nou_blocked'
const styleId = '_nou_blocklist_css'

function ensureStyle() {
  if (document.getElementById(styleId)) {
    return
  }

  const style = document.createElement('style')
  style.id = styleId
  style.textContent = `.${blockedClass}{display:none!important;}`
  ;(document.head || document.documentElement).appendChild(style)
}

function getBlocklist() {
  return window.NouTube?.getBlocklist?.() || createDefaultBlocklistSnapshot()
}

const itemMatches = (item: Element) => matchesBlocklist(item, getBlocklist())

function applyBlocklist(root: ParentNode = document) {
  ensureStyle()
  root.querySelectorAll?.(itemSelector).forEach((item) => {
    item.classList.toggle(blockedClass, itemMatches(item))
  })
}

export function installBlocklistFilter() {
  applyBlocklist()
  window.addEventListener(noutubeBlocklistEvent, () => applyBlocklist())

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      mutation.addedNodes.forEach((node) => {
        if (node instanceof Element) {
          if (node.matches(itemSelector)) {
            node.classList.toggle(blockedClass, itemMatches(node))
          }
          // Every enclosing card, as a repost's embedded post is a card too.
          for (let parent = node.closest(itemSelector); parent; parent = parent.parentElement?.closest(itemSelector) ?? null) {
            parent.classList.toggle(blockedClass, itemMatches(parent))
          }
          applyBlocklist(node)
        }
      })
    }
  })

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  })
}
