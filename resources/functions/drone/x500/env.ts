import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, constants, fsyncSync, lstatSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const validCameraTokenPattern = /^[\x21-\x7E]{32,}$/

export interface DroneEnvInspection {
  readonly envPath: string
  readonly exists: boolean
  readonly hasAppKey: boolean
  readonly hasCameraToken: boolean
  readonly cameraTokenLength: number
  readonly cameraTokenValid: boolean
  readonly port: string | null
  readonly apiPort: string | null
  readonly permissionsOk: boolean | null
  readonly modeOctal: string | null
}

export interface DroneEnvBootstrapResult {
  readonly envPath: string
  readonly created: boolean
  readonly generatedAppKey: boolean
  readonly generatedCameraToken: boolean
  readonly updatedPermissions: boolean
  readonly inspection: DroneEnvInspection
  /** Returned in memory only so interactive setup can optionally show it once. Never persisted to logs. */
  readonly newlyGeneratedCameraToken?: string
}

const defaultEnvTemplate = [
  'APP_NAME=Drone',
  'APP_ENV=local',
  'APP_URL=drone.localhost',
  'APP_KEY=',
  'PORT=3000',
  'PORT_API=3008',
  'DB_CONNECTION=sqlite',
  'DB_DATABASE_PATH=database/stacks.sqlite',
  'STACKS_DEFAULT_ROUTES=none',
  '',
  '# Explicit stateless camera-operator token, at least 32 characters. Generate locally.',
  'DRONE_CAMERA_TOKEN=',
  '',
].join('\n')

function parseEnvValue(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const quote = trimmed[0]
  if (quote === '"' || quote === '\'') {
    let out = ''
    for (let i = 1; i < trimmed.length; i++) {
      const ch = trimmed[i]!
      if (quote === '"' && ch === '\\' && i + 1 < trimmed.length) {
        out += trimmed[++i]!
        continue
      }
      if (ch === quote) {
        const rest = trimmed.slice(i + 1).trim()
        if (!rest || rest.startsWith('#')) return out
        break
      }
      out += ch
    }
  }
  const hash = trimmed.search(/\s+#/)
  return hash >= 0 ? trimmed.slice(0, hash).trim() : trimmed
}

function parseEnvEntries(content: string): Map<string, string> {
  const entries = new Map<string, string>()
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/, '')
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    entries.set(key, parseEnvValue(line.slice(eq + 1)))
  }
  return entries
}

function setEnvValue(content: string, key: string, value: string): string {
  const lines = content.split(/\r?\n/)
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`)
  let replaced = false
  const updated: string[] = []
  for (const line of lines) {
    if (pattern.test(line)) {
      if (!replaced) {
        replaced = true
        updated.push(`${key}=${value}`)
      }
      continue
    }
    updated.push(line)
  }
  if (!replaced) {
    if (updated.length > 0 && updated[updated.length - 1] !== '') updated.push('')
    updated.push(`${key}=${value}`)
  }
  return updated.join('\n').replace(/\n*$/, '\n')
}

function pathExistsOrSymlink(filePath: string): boolean {
  try {
    lstatSync(filePath)
    return true
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

function assertNotSymlink(filePath: string) {
  if (lstatSync(filePath).isSymbolicLink()) throw new Error('Refusing symlink .env file')
}

function writeEnvAtomically(envPath: string, content: string) {
  const tmpPath = `${envPath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
  const fd = openSync(tmpPath, flags, 0o600)
  try {
    writeSync(fd, content, undefined, 'utf8')
    fsyncSync(fd)
  }
  catch (error) {
    try { closeSync(fd) } catch {}
    try { unlinkSync(tmpPath) } catch {}
    throw error
  }
  closeSync(fd)
  try {
    renameSync(tmpPath, envPath)
  }
  catch (error) {
    try { unlinkSync(tmpPath) } catch {}
    throw error
  }
  try {
    const dirFd = openSync(dirname(envPath), constants.O_RDONLY)
    try { fsyncSync(dirFd) }
    finally { closeSync(dirFd) }
  }
  catch { /* ignore on filesystems that disallow directory fsync */ }
}

export function inspectDroneEnv(rootDir = process.cwd()): DroneEnvInspection {
  const root = resolve(rootDir)
  const envPath = join(root, '.env')
  if (!pathExistsOrSymlink(envPath)) {
    return {
      envPath,
      exists: false,
      hasAppKey: false,
      hasCameraToken: false,
      cameraTokenLength: 0,
      cameraTokenValid: false,
      port: null,
      apiPort: null,
      permissionsOk: null,
      modeOctal: null,
    }
  }
  assertNotSymlink(envPath)
  const content = readFileSync(envPath, 'utf8')
  const entries = parseEnvEntries(content)
  const appKey = entries.get('APP_KEY') ?? ''
  const cameraToken = entries.get('DRONE_CAMERA_TOKEN') ?? ''
  let permissionsOk: boolean | null = null
  let modeOctal: string | null = null
  if (process.platform !== 'win32') {
    const mode = statSync(envPath).mode & 0o777
    modeOctal = mode.toString(8).padStart(4, '0')
    permissionsOk = (mode & 0o077) === 0
  }
  return {
    envPath,
    exists: true,
    hasAppKey: appKey.length >= 16,
    hasCameraToken: cameraToken.length > 0,
    cameraTokenLength: cameraToken.length,
    cameraTokenValid: validCameraTokenPattern.test(cameraToken),
    port: entries.get('PORT') ?? null,
    apiPort: entries.get('PORT_API') ?? null,
    permissionsOk,
    modeOctal,
  }
}

export function bootstrapDroneEnv(options: { rootDir?: string, rotateCameraToken?: boolean } = {}): DroneEnvBootstrapResult {
  const root = resolve(options.rootDir ?? process.cwd())
  const envPath = join(root, '.env')
  const examplePath = join(root, '.env.example')
  const existed = pathExistsOrSymlink(envPath)
  if (existed) assertNotSymlink(envPath)
  const exampleExists = !existed && pathExistsOrSymlink(examplePath)
  if (exampleExists) assertNotSymlink(examplePath)
  const priorMode = existed && process.platform !== 'win32' ? statSync(envPath).mode & 0o777 : 0o600
  let content = existed
    ? readFileSync(envPath, 'utf8')
    : exampleExists ? readFileSync(examplePath, 'utf8') : defaultEnvTemplate

  const entries = parseEnvEntries(content)
  let generatedAppKey = false
  let generatedCameraToken = false
  let newlyGeneratedCameraToken: string | undefined

  const existingAppKey = entries.get('APP_KEY') ?? ''
  if (existingAppKey.length < 16) {
    const appKey = `base64:${randomBytes(32).toString('base64')}`
    content = setEnvValue(content, 'APP_KEY', appKey)
    generatedAppKey = true
  }

  const existingToken = entries.get('DRONE_CAMERA_TOKEN') ?? ''
  if (options.rotateCameraToken || !validCameraTokenPattern.test(existingToken)) {
    const token = randomBytes(32).toString('hex')
    content = setEnvValue(content, 'DRONE_CAMERA_TOKEN', token)
    generatedCameraToken = true
    newlyGeneratedCameraToken = token
  }

  let updatedPermissions = false
  if (!existed || generatedAppKey || generatedCameraToken) {
    writeEnvAtomically(envPath, content)
    if (existed && process.platform !== 'win32' && (priorMode & 0o077) !== 0) updatedPermissions = true
  }

  if (process.platform !== 'win32') {
    const currentMode = statSync(envPath).mode & 0o777
    if ((currentMode & 0o077) !== 0) {
      chmodSync(envPath, 0o600)
      updatedPermissions = true
    }
  }

  return {
    envPath,
    created: !existed,
    generatedAppKey,
    generatedCameraToken,
    updatedPermissions,
    inspection: inspectDroneEnv(root),
    ...(newlyGeneratedCameraToken ? { newlyGeneratedCameraToken } : {}),
  }
}
