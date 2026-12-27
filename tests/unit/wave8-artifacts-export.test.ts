import { describe, expect, it } from 'bun:test'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writePhotoArchive } from '../../resources/functions/artifacts/completed-directory'
import { writeIndexMap } from '../../resources/functions/drone/agriculture/index-map'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { photoModel } from '../../resources/functions/drone/mapping/photo-marks'

describe('Wave 8 Chunk 7: artifacts, exports and strict parsers', () => {
  it('W8-7.1: rejects symlinked ancestor directories above photo.source in writePhotoArchive', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wave8-completed-dir-'))
    try {
      const realBase = join(root, 'real')
      const photoDir = join(realBase, 'sub')
      await mkdir(photoDir, { recursive: true })
      const photoBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
      await writeFile(join(photoDir, 'a.png'), photoBytes)
      const linkDir = join(root, 'link')
      await symlink(realBase, linkDir)
      const target = join(root, 'out')
      await expect(
        writePhotoArchive(
          target,
          [{ path: 'data.txt', contents: 'ok' }],
          '{"ok":true}\n',
          [{
            path: 'images/a.png',
            source: join(linkDir, 'sub', 'a.png'),
            bytes: photoBytes.length,
            sha256: pestHash(photoBytes),
          }],
        ),
      ).rejects.toThrow(/symbolic link/)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('W8-7.11: rejects bare carriage returns embedded inside photoModel lines', () => {
    const validCam = '1 SIMPLE_RADIAL 640 480 500 320 240 0\n'
    const badCam = '1 SIMPLE_RADIAL 640 480 500 320 240 0\r1 SIMPLE_RADIAL 640 480 500 320 240 0\n'
    expect(() => photoModel(badCam, '')).toThrow('Invalid photo model or marks')

    const badImg = '1 1 0 0 0 0 0 0 1 a.jpg\r2 1 0 0 0 0 0 0 1 b.jpg\n\n'
    expect(() => photoModel(validCam, badImg)).toThrow('Invalid photo model or marks')
  })

  it('W8-7.12: rejects non-float32-exact noData sentinel in pairedIndexMap', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wave8-index-map-'))
    try {
      const buf = Buffer.alloc(4)
      buf.writeFloatLE(0.5, 0)
      await writeFile(join(root, 'red.f32'), buf)
      await writeFile(join(root, 'nir.f32'), buf)
      const digest = pestHash(buf)
      const metaPath = join(root, 'index.json')
      await writeFile(metaPath, JSON.stringify({
        profile: 'paired-index-f32le-v1',
        source: 'synthetic',
        visit: 'v-1',
        grid: 'declared-registered-north-up',
        bands: 'declared-common-linear-scale',
        width: 1,
        height: 1,
        crs: 'EPSG:32610',
        westM: 500000,
        northM: 4000000,
        pitchM: 1,
        noData: -9999.1,
        redSha256: digest,
        nirSha256: digest,
      }))
      await expect(writeIndexMap(metaPath, join(root, 'out'))).rejects.toThrow('Invalid paired index raster')
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
