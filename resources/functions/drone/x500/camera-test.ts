import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { runBoundedHostProcess } from '../../host/process'
import { captureSingleStill } from '../payloads/artifact'
import { resolveCameraPython } from '../camera/python'
import { runPayloadBench } from '../payloads/bench'
import { createPayloadCaptureSession } from '../payloads/capture'
import { openPiAiCameraPayload } from '../payloads/pi-camera'
import { createPayloadPoseTimeline } from '../payloads/pose'
import { maxImx500ModelBytes, probePiCameraPython, probeRpicamImx500, readBoundedRegularBytes } from './camera-probes'
import { expectedImx500ModelPath, expectedImx500ModelSha256 } from './doctor'

export interface CameraTestStep {
  readonly id: string
  readonly title: string
  readonly status: 'pass' | 'warn' | 'fail' | 'skip'
  readonly summary: string
  readonly fix?: string
}

export interface X500CameraTestReport {
  readonly kind: 'x500-camera-test-v1'
  readonly overall: 'pass' | 'review' | 'fail'
  readonly steps: readonly CameraTestStep[]
  readonly liveCapture?: {
    readonly directory: string
    readonly imageFile: string
    readonly manifestFile: string
    readonly jpegBytes: number
    readonly clockUncertaintyMs: number
  }
  readonly physicalFlightEnabled: false
}

export async function runX500CameraTest(options: { live?: boolean, output?: string, rootDir?: string } = {}): Promise<X500CameraTestReport> {
  const rootDir = resolve(options.rootDir ?? process.cwd())
  const steps: CameraTestStep[] = []
  let python: string | null = null
  try {
    python = resolveCameraPython()
  }
  catch (error) {
    steps.push({
      id: 'camera-python-config',
      title: 'Camera Python interpreter configuration',
      status: 'fail',
      summary: error instanceof Error ? error.message : 'Invalid DRONE_CAMERA_PYTHON setting.',
      fix: 'Unset DRONE_CAMERA_PYTHON or set it to /usr/bin/python3.',
    })
  }

  // 1. Replay payload bench (runs on every platform to verify Stacks capture, ACK, clock sync, manifest)
  try {
    const bench = await runPayloadBench()
    const ok = Boolean(bench.capture && bench.capture.jpeg.byteLength > 0)
    steps.push({
      id: 'replay-pipeline',
      title: 'Stacks capture, ACK and manifest pipeline (replay)',
      status: ok ? 'pass' : 'fail',
      summary: ok
        ? `Replay capture succeeded (${bench.capture!.camera.width}x${bench.capture!.camera.height}, ${bench.capture!.jpeg.byteLength} bytes JPEG).`
        : 'Replay capture bench did not return an image.',
    })
  }
  catch (error) {
    steps.push({
      id: 'replay-pipeline',
      title: 'Stacks capture, ACK and manifest pipeline (replay)',
      status: 'fail',
      summary: error instanceof Error ? error.message : 'Replay capture bench failed',
    })
  }

  // 2. Linux / Pi 5 IMX500 software & sensor checks
  if (process.platform !== 'linux') {
    steps.push({
      id: 'pi5-camera-hardware',
      title: 'Pi AI Camera (IMX500) hardware checks',
      status: 'skip',
      summary: `Running on ${process.platform}/${process.arch}. Run ./buddy x500:camera-test on your Raspberry Pi 5 to verify Picamera2, IMX500 model and sensor.`,
    })
    if (options.live) {
      steps.push({
        id: 'live-still',
        title: 'Live IMX500 still capture',
        status: 'fail',
        summary: '--live requires Linux on Raspberry Pi 5 with a connected Pi AI Camera.',
        fix: 'Run ./buddy x500:camera-test --live --output /tmp/pi-still on your Raspberry Pi 5.',
      })
    }
  }
  else {
    let pyOk = false
    if (python) {
      pyOk = probePiCameraPython(python, 5000)
      steps.push({
        id: 'python-packages',
        title: 'Raspberry Pi OS camera packages (picamera2, opencv, IMX500)',
        status: pyOk ? 'pass' : 'fail',
        summary: pyOk ? `Verified imports using ${python}.` : 'Missing python3-picamera2, python3-opencv or imx500-all.',
        ...(pyOk ? {} : { fix: 'Run: sudo apt update && sudo apt install -y imx500-all python3-picamera2 python3-opencv && sudo reboot' }),
      })
    }

    if (existsSync(expectedImx500ModelPath)) {
      const modelBytes = readBoundedRegularBytes(expectedImx500ModelPath, maxImx500ModelBytes)
      if (!modelBytes) {
        steps.push({
          id: 'imx500-model',
          title: 'IMX500 SSD MobileNet person model',
          status: 'fail',
          summary: `Unable to read regular model file ${expectedImx500ModelPath} within ${maxImx500ModelBytes} bytes.`,
          fix: 'Verify file permissions on /usr/share/imx500-models/ or reinstall imx500-all.',
        })
      }
      else {
        const sha = createHash('sha256').update(modelBytes).digest('hex')
        const matches = sha === expectedImx500ModelSha256
        steps.push({
          id: 'imx500-model',
          title: 'IMX500 SSD MobileNet person model',
          status: matches ? 'pass' : 'warn',
          summary: matches ? 'Model SHA-256 matches the verified Debian package.' : `Model SHA-256 differs (${sha.slice(0, 12)}...).`,
          ...(matches ? {} : { fix: 'Run /usr/bin/python3 tests/hardware/check_imx500_sdk.py -v to inspect SDK compatibility.' }),
        })
      }
    }
    else {
      steps.push({
        id: 'imx500-model',
        title: 'IMX500 SSD MobileNet person model',
        status: 'fail',
        summary: `Missing ${expectedImx500ModelPath}.`,
        fix: 'Run: sudo apt update && sudo apt install -y imx500-all && sudo reboot',
      })
    }

    const rpicam = probeRpicamImx500(5000)
    const found = rpicam.detected
    steps.push({
      id: 'sensor-detect',
      title: 'Detected IMX500 sensor (rpicam-hello --list-cameras)',
      status: found ? 'pass' : 'warn',
      summary: found ? 'IMX500 sensor detected.' : 'No IMX500 sensor reported by rpicam-hello.',
      ...(found ? {} : { fix: 'Power off Pi 5, check 15-to-22-pin CSI cable orientation, install imx500-all, and reboot.' }),
    })

    const sdkScript = resolve(rootDir, 'tests/hardware/check_imx500_sdk.py')
    if (python && pyOk && existsSync(sdkScript)) {
      let sdkOk = false
      try {
        const sdk = await runBoundedHostProcess([python, sdkScript], {
          cwd: rootDir,
          timeoutMs: 15000,
          stdoutBytes: 65_536,
          stderrBytes: 65_536,
          env: { ...process.env, LC_ALL: 'C' },
          label: 'IMX500 SDK contract check',
        })
        sdkOk = sdk.exitCode === 0
      }
      catch {
        sdkOk = false
      }
      steps.push({
        id: 'imx500-sdk-contract',
        title: 'Picamera2 IMX500 SDK tensor/crop contract check',
        status: sdkOk ? 'pass' : 'warn',
        summary: sdkOk ? 'check_imx500_sdk.py passed.' : 'check_imx500_sdk.py reported an SDK contract mismatch.',
        ...(sdkOk ? {} : { fix: `Run ${python} tests/hardware/check_imx500_sdk.py -v for details.` }),
      })
    }

    if (options.live) {
      if (!options.output) {
        steps.push({
          id: 'live-still',
          title: 'Live IMX500 still capture',
          status: 'fail',
          summary: '--live requires --output <new-directory>.',
          fix: 'Pass --output /tmp/pi-camera-still (must not exist yet).',
        })
      }
      else {
        let adapter: Awaited<ReturnType<typeof openPiAiCameraPayload>> | undefined
        let session: ReturnType<typeof createPayloadCaptureSession> | undefined
        try {
          adapter = await openPiAiCameraPayload({ project: rootDir })
          session = createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline() })
          const captured = await captureSingleStill(session, options.output, null)
          steps.push({
            id: 'live-still',
            title: 'Live IMX500 still capture',
            status: 'pass',
            summary: `Saved ${captured.timing.jpegBytes} bytes JPEG to ${captured.files.directory} (clock +/-${captured.timing.clockUncertaintyMs.toFixed(2)} ms).`,
          })
          return {
            kind: 'x500-camera-test-v1',
            overall: steps.some(s => s.status === 'fail') ? 'fail' : steps.some(s => s.status === 'warn') ? 'review' : 'pass',
            steps,
            liveCapture: {
              directory: captured.files.directory,
              imageFile: captured.files.image,
              manifestFile: captured.files.manifest,
              jpegBytes: captured.timing.jpegBytes,
              clockUncertaintyMs: captured.timing.clockUncertaintyMs,
            },
            physicalFlightEnabled: false,
          }
        }
        catch (error) {
          steps.push({
            id: 'live-still',
            title: 'Live IMX500 still capture',
            status: 'fail',
            summary: error instanceof Error ? error.message : 'Live IMX500 still capture failed',
            fix: 'Stop any running /camera session first, verify ribbon cable and imx500-all, then retry.',
          })
        }
        finally {
          if (session) session.close()
          else adapter?.close()
          if (adapter?.closed) {
            let closeTimer: ReturnType<typeof setTimeout> | undefined
            try {
              await Promise.race([
                adapter.closed.catch(() => {}),
                new Promise<void>((resolve) => {
                  closeTimer = setTimeout(resolve, 2000)
                  closeTimer.unref?.()
                }),
              ])
            }
            finally {
              if (closeTimer) clearTimeout(closeTimer)
            }
          }
        }
      }
    }
  }

  const overall: X500CameraTestReport['overall'] = steps.some(s => s.status === 'fail')
    ? 'fail'
    : steps.some(s => s.status === 'warn')
      ? 'review'
      : 'pass'

  return { kind: 'x500-camera-test-v1', overall, steps, physicalFlightEnabled: false }
}

export function formatX500CameraTestReport(report: X500CameraTestReport): string {
  const tag: Record<CameraTestStep['status'], string> = {
    pass: '[OK]    ',
    warn: '[REVIEW]',
    fail: '[FIX]   ',
    skip: '[SKIP]  ',
  }
  const lines = [
    `Pi AI Camera (IMX500) Self-Test [${report.overall.toUpperCase()}]`,
    '',
  ]
  for (const step of report.steps) {
    lines.push(`  ${tag[step.status]} ${step.title}: ${step.summary}`)
    if (step.fix) lines.push(`           Fix: ${step.fix}`)
  }
  return lines.join('\n')
}
