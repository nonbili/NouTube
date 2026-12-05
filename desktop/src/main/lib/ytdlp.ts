import { app } from 'electron'
import { join } from 'path'
import { existsSync, chmodSync, renameSync, rmSync, writeFileSync } from 'fs'
import { spawn } from 'child_process'

const RELEASE_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download'

// Standalone builds bundle Python and mutagen, which embedding cover art in Opus needs. On Linux
// the plain `yt-dlp` release is a zipapp run by the system Python, so the standalone build is
// saved under its own name to replace a zipapp downloaded by an older version.
function getBinaryName(): string | undefined {
  switch (process.platform) {
    case 'linux':
      return process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux'
    case 'darwin':
      return 'yt-dlp_macos'
    case 'win32':
      return 'yt-dlp.exe'
  }
}

function getBinaryUrl(): string {
  const name = getBinaryName()
  if (!name) {
    throw new Error(`Unsupported platform: ${process.platform}`)
  }
  return `${RELEASE_URL}/${name}`
}

export function getYtDlpPath(): string {
  const name = process.platform === 'darwin' ? 'yt-dlp' : getBinaryName() || 'yt-dlp'
  return join(app.getPath('userData'), name)
}

// The zipapp an older version downloaded on Linux.
function getLegacyLinuxPath(): string | null {
  if (process.platform !== 'linux') return null
  const legacyPath = join(app.getPath('userData'), 'yt-dlp')
  return existsSync(legacyPath) ? legacyPath : null
}

// The Linux zipapp runs on the system Python, which may lack mutagen.
export function canEmbedOpusThumbnail(binaryPath: string): boolean {
  return binaryPath === getYtDlpPath()
}

let installing: Promise<void> | null = null

// Callers share one in-flight download, so an update and a first download never write the same
// temporary file at once.
function installBinary(url: string, binaryPath: string): Promise<void> {
  installing ??= downloadBinary(url, binaryPath).finally(() => {
    installing = null
  })
  return installing
}

// Written beside the binary and moved over it only once it runs, so a failed or partial download
// never replaces a working binary.
async function downloadBinary(url: string, binaryPath: string) {
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Failed to download yt-dlp: ${res.status} ${res.statusText}`)
  }

  const buffer = await res.arrayBuffer()
  const tempPath = `${binaryPath}.download`
  try {
    writeFileSync(tempPath, Buffer.from(buffer))
    if (process.platform !== 'win32') {
      chmodSync(tempPath, 0o755)
    }
    if (!(await getLocalVersion(tempPath))) {
      throw new Error('Downloaded yt-dlp failed to run')
    }
    renameSync(tempPath, binaryPath)
  } finally {
    rmSync(tempPath, { force: true })
  }

  const legacyPath = getLegacyLinuxPath()
  if (legacyPath) {
    rmSync(legacyPath, { force: true })
  }
}

async function getLocalVersion(binaryPath = getYtDlpPath()): Promise<string | null> {
  if (!existsSync(binaryPath)) return null

  return new Promise((resolve) => {
    const proc = spawn(binaryPath, ['--version'])
    let stdout = ''
    proc.stdout.on('data', (d) => (stdout += d))
    proc.on('close', (code) => {
      if (code === 0) resolve(stdout.trim())
      else resolve(null)
    })
    proc.on('error', () => resolve(null))
  })
}

async function getLatestVersion(): Promise<string | null> {
  try {
    const res = await fetch('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest')
    if (!res.ok) return null
    const data = (await res.json()) as any
    return data.tag_name
  } catch {
    return null
  }
}

export async function updateYtDlp(force = false): Promise<string> {
  const binaryPath = getYtDlpPath()
  const url = getBinaryUrl()

  if (!force) {
    const [local, latest] = await Promise.all([getLocalVersion(), getLatestVersion()])
    if (local && latest && latest.includes(local)) {
      console.log(`yt-dlp is already up to date (${local})`)
      return binaryPath
    }
  }

  console.log(`Updating yt-dlp from ${url}`)
  await installBinary(url, binaryPath)
  console.log(`yt-dlp updated at ${binaryPath}`)
  return binaryPath
}

export async function ensureYtDlp(): Promise<string> {
  const binaryPath = getYtDlpPath()
  if (existsSync(binaryPath)) {
    return binaryPath
  }

  const url = getBinaryUrl()
  console.log(`Downloading yt-dlp from ${url}`)
  try {
    await installBinary(url, binaryPath)
  } catch (e) {
    // Keep using the zipapp until the standalone build can be fetched, rather than failing every
    // download while GitHub is unreachable. Embedding Opus cover art may fail with it.
    const legacyPath = getLegacyLinuxPath()
    if (legacyPath) {
      console.error('Failed to download standalone yt-dlp, using the existing one', e)
      return legacyPath
    }
    throw e
  }
  console.log(`yt-dlp downloaded to ${binaryPath}`)
  return binaryPath
}
