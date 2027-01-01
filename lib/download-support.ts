import NouTubeViewModule from '@/modules/nou-tube-view'
import { isIos } from '@/lib/utils'

// Some iOS builds ship without the downloader.
export const canDownload = !isIos || 'downloadVideo' in NouTubeViewModule
