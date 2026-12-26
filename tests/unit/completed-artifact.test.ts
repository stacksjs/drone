import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { completedArtifactLimits, photoArchiveLimits, writeCompletedArtifact, writePhotoArchive, writeVisitArchive, writeMarkerReview } from '../../resources/functions/artifacts/completed-directory'
import { runTestSpawnSync } from '../helpers/spawn-isolated'

test('completed artifacts snapshot bytes, publish private complete files and never overwrite another artifact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'completed-artifact-'))
  try {
    const target = join(root, 'artifact'), bytes = new Uint8Array([1, 2, 3])
    const pending = writeCompletedArtifact(target, [{ path: 'images/a.bin', contents: bytes }, { path: 'report.json', contents: '{"ok":true}\n' }], '{"version":1}\n')
    bytes.fill(0)
    const output = await pending
    expect(output.directory).toBe(target)
    expect(Array.from(await readFile(join(target, 'images/a.bin')))).toEqual([1, 2, 3])
    expect(JSON.parse(await readFile(output.manifest, 'utf8'))).toEqual({ version: 1 })
    expect(await readdir(target)).not.toContain('manifest.pending.json')
    expect((await stat(target)).mode & 0o777).toBe(0o700)
    expect((await stat(output.manifest)).mode & 0o777).toBe(0o600)
    await expect(writeCompletedArtifact(target, [], '{"version":2}')).rejects.toThrow('EEXIST')
    expect(JSON.parse(await readFile(output.manifest, 'utf8'))).toEqual({ version: 1 })
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('Buffer views are copied before asynchronous publication', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifact-buffer-'))
  try {
    const bytes = Buffer.from([4, 5, 6])
    const pending = writeCompletedArtifact(join(root, 'data'), [{ path: 'bytes.bin', contents: bytes }], '{}')
    bytes.fill(0)
    await pending
    expect(Array.from(await readFile(join(root, 'data/bytes.bin')))).toEqual([4, 5, 6])
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('invalid paths, collisions, shared bytes and malformed manifests fail before creating a directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifact-paths-'))
  try {
    const bad = [
      [{ path: '../outside', contents: '' }],
      [{ path: '/absolute', contents: '' }],
      [{ path: 'a//b', contents: '' }],
      [{ path: 'a', contents: '' }, { path: 'a/b', contents: '' }],
      [{ path: 'A.bin', contents: '' }, { path: 'a.bin', contents: '' }],
      [{ path: 'manifest.json', contents: '{}' }],
      [{ path: 'manifest.pending.json', contents: '{}' }],
      [{ path: 'shared.bin', contents: new Uint8Array(new SharedArrayBuffer(1)) }],
    ]
    for (const [i, entries] of bad.entries()) {
      const path = join(root, `bad-${i}`)
      await expect(writeCompletedArtifact(path, entries, '{}')).rejects.toThrow()
      await expect(stat(path)).rejects.toThrow('ENOENT')
    }
    await expect(writeCompletedArtifact(join(root, 'bad-json'), [], '{private')).rejects.toThrow('manifest')
    await expect(writeCompletedArtifact(join(root, 'array-json'), [], '[]')).rejects.toThrow('object')
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('an explicitly empty artifact directory exists before its completion manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifact-empty-'))
  try {
    const result = await writeCompletedArtifact(join(root, 'data'), [], '{}', { directories: ['images'] })
    expect(await readdir(join(result.directory, 'images'))).toEqual([])
    expect((await stat(join(result.directory, 'images'))).mode & 0o777).toBe(0o700)
    await expect(writeCompletedArtifact(join(root, 'bad'), [{ path: 'a', contents: '' }], '{}', { directories: ['a/b'] })).rejects.toThrow('collision')
    await expect(stat(join(root, 'bad'))).rejects.toThrow('ENOENT')
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

// Public filesystem seam catches portable path validation before mutation, not hardware durability.
test('case aliases in implicit and explicit directories fail before creating the artifact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifact-directory-aliases-'))
  try {
    const cases = [
      { files: ['Images/a.bin', 'images/b.bin'], directories: [] },
      { files: ['Images/a.bin'], directories: ['images'] },
      { files: [], directories: ['Images', 'images'] },
      { files: ['images/Nested/a.bin', 'images/nested/b.bin'], directories: [] },
      { files: [], directories: ['Images/Nested', 'Images/nested'] },
      { files: ['Images', 'images/a.bin'], directories: [] },
      { files: ['images/nested'], directories: ['Images/Nested/empty'] },
      { files: [], directories: ['manifest.json/empty'] },
    ]
    for (const [index, fixture] of cases.entries()) {
      const target = join(root, `bad-${index}`)
      const entries = fixture.files.map(path => ({ path, contents: '' }))
      await expect(writeCompletedArtifact(target, entries, '{}', { directories: fixture.directories })).rejects.toThrow()
      await expect(stat(target)).rejects.toThrow('ENOENT')
    }
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('UTF-8 manifest, file count and total byte limits reject before creating the artifact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifact-resource-limits-'))
  try {
    // Character count fits, while two-byte UTF-8 characters exceed the byte cap.
    const manifest = JSON.stringify({ label: 'é'.repeat(completedArtifactLimits.manifestBytes / 2) })
    expect(manifest.length).toBeLessThan(completedArtifactLimits.manifestBytes)
    const manifestTarget = join(root, 'manifest-bytes')
    await expect(writeCompletedArtifact(manifestTarget, [], manifest)).rejects.toThrow('manifest byte limit')
    await expect(stat(manifestTarget)).rejects.toThrow('ENOENT')
    const countTarget = join(root, 'file-count')
    const tooMany = Array.from({ length: completedArtifactLimits.files + 1 }, (_, index) => ({ path: `${index}.bin`, contents: '' }))
    await expect(writeCompletedArtifact(countTarget, tooMany, '{}')).rejects.toThrow('resource limit')
    const overflow = Array.from({ length: 2305 }, (_, i) => ({ path: i + '.png', contents: '' }))
    await expect(writePhotoArchive(countTarget, overflow, '{}')).rejects.toThrow('resource limit')
    await expect(stat(countTarget)).rejects.toThrow('ENOENT')
    // Reuse a small buffer: accounting must reject before allocating 128 MiB of snapshots.
    const bytes = new Uint8Array(completedArtifactLimits.bytes / completedArtifactLimits.files)
    const tooLarge = Array.from({ length: completedArtifactLimits.files }, (_, index) => ({ path: `${index}.bin`, contents: bytes }))
    const bytesTarget = join(root, 'total-bytes')
    await expect(writeCompletedArtifact(bytesTarget, tooLarge, '{}')).rejects.toThrow('Artifact byte limit')
    await expect(writePhotoArchive(bytesTarget, tooLarge, '{}')).rejects.toThrow('Artifact byte limit')
    await expect(stat(bytesTarget)).rejects.toThrow('ENOENT')
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('photo publication copies multiple chunks and snapshots names and hashes before any await', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photo-publication-'))
  try {
    const source = join(root, 'capture.png'), target = join(root, 'published')
    const original = Buffer.alloc(3 * 128 * 1024 + 37)
    for (let i = 0; i < original.length; i++) original[i] = i % 241
    await writeFile(source, original)
    const photo = { source, path: 'images/sample.png', bytes: original.length, sha256: createHash('sha256').update(original).digest('hex') }
    const job = writePhotoArchive(target, [], '{}', [photo])
    photo.path = '../other'
    photo.source = 'missing'
    photo.sha256 = '0'.repeat(64)
    await job
    await writeFile(source, 'replaced')
    const saved = join(target, 'images/sample.png')
    expect((await readFile(saved)).equals(original)).toBe(true)
    expect((await stat(saved)).mode & 0o777).toBe(0o600)
    expect(await readFile(join(target, 'manifest.json'), 'utf8')).toBe('{}')
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('an archive can be published through a symlinked parent directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifact-parent-'))
  try {
    await mkdir(join(root, 'real'))
    await symlink(join(root, 'real'), join(root, 'alias'))
    await writeCompletedArtifact(join(root, 'alias', 'archive'), [{ path: 'data/one.txt', contents: 'one' }], '{}')
    expect((await readdir(join(root, 'real', 'archive'))).sort()).toEqual(['data', 'manifest.json'])
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('source changes and symlinks cannot complete a partial photo archive', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photo-interrupted-'))
  try {
    const source = join(root, 'source'), link = join(root, 'link')
    await writeFile(source, 'image')
    await symlink(source, link)
    const first = { source, path: 'images/first.png', bytes: 5, sha256: createHash('sha256').update('image').digest('hex') }
    for (const [i, change] of [{ source: link }, { bytes: 6 }, { bytes: 4 }, { sha256: '0'.repeat(64) }, { source: join(root, 'absent') }].entries()) {
      const target = join(root, 'attempt-' + i)
      await expect(writePhotoArchive(target, [], '{}', [first, { ...first, path: 'images/second.png', ...change }])).rejects.toThrow()
      expect(await readFile(join(target, first.path), 'utf8')).toBe('image')
      expect(await readdir(target)).toEqual(['images'])
      await expect(writePhotoArchive(target, [], '{}', [first])).rejects.toThrow('EEXIST')
    }
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('invalid photo paths, collisions and aggregate limits fail before creating the archive', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photo-limit-'))
  try {
    const target = join(root, 'new')
    const photo = { source: 'unused', path: 'images/a.png', bytes: photoArchiveLimits.single, sha256: 'a'.repeat(64) }
    const large = Array.from({ length: photoArchiveLimits.bytes / photoArchiveLimits.single + 1 }, (_, i) =>
      ({ ...photo, path: 'images/p-' + i + '.png' }))
    await expect(writePhotoArchive(target, [], '{}', large)).rejects.toThrow('Photo archive byte limit')
    await expect(writePhotoArchive(target, [], '{}', [{ ...photo, path: '../x.png' }])).rejects.toThrow('Unsafe artifact entry path')
    for (const change of [{ path: 'images/a.png' }, { bytes: photo.bytes + 1 }, { bytes: 0 }, { sha256: '123' }]) {
      await expect(writePhotoArchive(target, [], '{}', [photo, { ...photo, path: 'images/b.png', ...change }])).rejects.toThrow('Invalid archive photo')
    }
    await expect(writePhotoArchive(target, [{ path: 'Images/A.png', contents: '' }], '{}', [photo])).rejects.toThrow()
    await expect(stat(target)).rejects.toThrow('ENOENT')
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('visit storage requires five bounded members per frame and refuses an incomplete transfer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'visit-storage-'))
  try {
    const target = join(root, 'new'), source = join(root, 'source')
    await writeFile(source, 'original')
    const digest = createHash('sha256').update('original').digest('hex')
    const set = ['capture.json', 'capture.jpg', 'corrected/manifest.json', 'corrected/calibration.json', 'corrected/image.png']
      .map(member => ({ path: 'first/' + member, source, bytes: 8, sha256: digest }))
    for (const change of [{ path: 'second/capture.jpg' }, { path: 'first/extra.jpg' }, { bytes: 8388609 },
      { path: 'first/capture.json' }, { path: '../capture.jpg' }]) {
      const files = set.map((f, i) => i === 1 ? { ...f, ...change } : f)
      await expect(writeVisitArchive(target, '{}', '{}', files)).rejects.toThrow()
      await expect(stat(target)).rejects.toThrow('ENOENT')
    }
    const altered = set.map((f, i) => i === 4 ? { ...f, sha256: '0'.repeat(64) } : f)
    await expect(writeVisitArchive(target, '{}', '{}', altered)).rejects.toThrow('changed')
    await expect(stat(join(target, 'manifest.json'))).rejects.toThrow('ENOENT')
    await expect(writeVisitArchive(target, '{}', '{}', set)).rejects.toThrow('EEXIST')
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('blind review publishes only complete ordered pairs and fails closed on changed bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'marker-review-'))
  try {
    const target = join(root, 'review'), source = join(root, 'sample')
    await writeFile(source, 'a')
    const member = { path: 'photos/field-001/image.png', bytes: 1, source, sha256: createHash('sha256').update('a').digest('hex') }
    const info = { ...member, path: 'photos/field-001/manifest.json' }
    for (const files of [[], [member], [info, member], [member, { ...info, path: 'photos/field-001/plan.json' }],
      [member, { ...info, bytes: 65537 }], [member, info, member, info]])
      await expect(writeMarkerReview(target, 'page', '{}', files)).rejects.toThrow()
    await expect(stat(target)).rejects.toThrow()
    await writeFile(source, 'b')
    await expect(writeMarkerReview(target, 'page', '{}', [member, info])).rejects.toThrow()
    await expect(stat(join(target, 'manifest.json'))).rejects.toThrow()
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('a destination without enough free space is refused before it is created', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifact-space-'))
  try {
    const target = join(root, 'data')
    const script = `import { writeCompletedArtifact } from ${JSON.stringify(join(process.cwd(), 'resources/functions/artifacts/completed-directory.ts'))}
      await writeCompletedArtifact(${JSON.stringify(target)}, [{ path: 'a.txt', contents: 'a' }], '{}').then(() => console.log('written'), error => console.log(error.name))`
    for (const [fault, expected] of [['full', 'ArtifactSpaceError'], ['', 'written']] as const) {
      const run = runTestSpawnSync(process.execPath, ['--preload', './tests/fixtures/artifacts/storage-fault.ts', '-e', script], { env: { ...process.env, DRONE_STORAGE_FAULT: fault }, encoding: 'utf8', timeout: 30_000 })
      expect(run.stdout.trim()).toBe(expected)
      expect(await stat(target).then(() => true, () => false)).toBe(expected === 'written')
    }
  }
  finally { await rm(root, { recursive: true, force: true }) }
})
