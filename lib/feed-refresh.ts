import { feederLoop } from './feeder'

// User-initiated refreshes from the feed UI. The extension replaces this module,
// because its pages have to ask the background to do the fetching.
export { refreshChannelFeed } from './feeder'

export const refreshAllFeeds = () => feederLoop({ force: true })
