import { checkSurvey, generateSurvey, height, surveyFiles, width } from './farm-memory-survey'
import { replayFiles } from './check-index-replay'
import assert from 'node:assert/strict'
import { runDetachedCommand } from './lib/bounded-spawn'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { farmInstaller } from './farm-installer'

// The BCM2712 kernel runs on QEMU virt. No Pi peripherals, host mounts or network.
const kernelSha256 = '82de5adb205ea83b17529f6226703c9a60f69bc52c4804f7c432830ca136fbeb'
const image = 'debian@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0'
const [kernel, directory, revision, installerSha256, packageReceipt] = process.argv.slice(2)
assert(kernel && directory && revision && installerSha256 && packageReceipt && process.argv.length === 7
  && /^[a-f0-9]{40}$/.test(revision) && /^[a-f0-9]{64}$/.test(installerSha256),
  'Supply kernel_2712.img, transfer directory, full Drone revision, independent installer SHA-256 and package receipt')
const label = 'drone-farm-linux-arm64-' + revision.slice(0, 12)
const scratch = mkdtempSync(join(tmpdir(), 'pi-pages-'))
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')

async function run(tool: string, ...args: string[]) {
  const child = await runDetachedCommand(tool, args, { cwd: scratch, captureStdout: true, captureStderr: true, timeoutMs: 240000 })
  assert.equal(child.timedOut, false, tool + ' timed out')
  assert.equal(child.exitCode, 0, tool + ' failed ' + child.stderr)
  return child.stdout.trim()
}

const memoryMiB = 1024
const init = `#!/bin/sh
set -eu
test "$$" = 1
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LANG=C HOME=/home/operator
mount -t devtmpfs devtmpfs /dev
exec >/dev/console 2>&1 </dev/null
mount -t proc proc /proc
mount -t sysfs sysfs /sys
trap 'echo b > /proc/sysrq-trigger' EXIT
test "$(getconf PAGESIZE)" = 16384
grep "^MemTotal:" /proc/meminfo
grep -Eq "^SwapTotal: +0 kB$" /proc/meminfo
mount -t tmpfs -o size=256m tmpfs /home
mkdir -m 700 "$HOME"
chown 1000:1000 "$HOME"
setpriv --reuid=1000 --regid=1000 --clear-groups --no-new-privs /bin/sh -ec '
test "$(id -u)" = 1000
echo "PI-PAGES $(uname -r) $(uname -m) $(getconf PAGESIZE) $(id -u)"
cd /transfer
/bin/sh ./*.sh
cd "$HOME"/drone-bench.*/drone-farm-linux-arm64-*
tr -d "\\n" < build.json
echo
# Exercise retained evidence on a separate copy. Preserve the installed trial.
original=../trial/collection
copy="$HOME/replay"
cp -R "$original" "$copy"
set -- $(sha256sum "$original/attempt/manifest.json")
attempt=$1
./drone farming:verify "$copy" "$attempt" --summary > "$HOME/before.json"
set -- "$copy"/dataset/bands/*.uint16le
band=$1
test -s "$band"
first=$(od -An -N1 -tu1 "$band")
replacement=A
if test "$first" -eq 65; then replacement=B; fi
printf "%s" "$replacement" | dd of="$band" bs=1 count=1 conv=notrunc status=none
source="$original/dataset/bands/$(basename "$band")"
test "$(stat -c %s "$band")" = "$(stat -c %s "$source")"
if cmp -s "$band" "$source"; then exit 1; fi
result=0
./drone farming:verify "$copy" "$attempt" --summary > "$HOME/damaged.out" 2> "$HOME/damaged.err" || result=$?
test "$result" = 1
test ! -s "$HOME/damaged.out"
printf "%s\\n" "Farming collection verification unavailable: invalid retained evidence or output failure" | cmp - "$HOME/damaged.err"
cp "$source" "$band"
./drone farming:verify "$copy" "$attempt" --summary > "$HOME/restored.json"
cmp "$HOME/before.json" "$HOME/restored.json"
cat "$HOME/restored.json"
echo PI-BAND-REFUSAL-VERIFIED
# Recreate the two answers saved by the offline short-walk rehearsal.
survey=../trial/scouting/survey.csv
./drone farming:worksheet "$survey" "$HOME/blank.csv" --draw 42,2 > "$HOME/plan.json"
cmp "$HOME/blank.csv" ../trial/scouting/blind/checks.csv
sed -e "s/^cell-63,unchecked$/cell-63,present/" -e "s/^cell-78,unchecked$/cell-78,absent/" "$HOME/blank.csv" > "$HOME/returned.csv"
result=0
./drone farming:compare "$survey" "$HOME/returned.csv" --draw-plan "$HOME/plan.json" || result=$?
test "$result" = 2
sed "s/size\\":2/size\\":3/" "$HOME/plan.json" > "$HOME/changed.json"
result=0
./drone farming:compare "$survey" "$HOME/returned.csv" --draw-plan "$HOME/changed.json" > "$HOME/changed.out" 2>"$HOME/changed.err" || result=$?
test "$result" = 1
test ! -s "$HOME/changed.out"
grep -q "Scouting comparison unavailable" "$HOME/changed.err"
echo PI-DRAW-REFUSAL-VERIFIED
result=0
./drone farming:roots examples/roots/plan.json "$HOME/roots" --checks examples/roots/checks --as-of 1796641500000 || result=$?
test "$result" = 2
cat "$HOME/roots/review.json"
result=0
./drone agriculture:index examples/index-map/later/input.json "$HOME/change" --baseline examples/index-map/earlier/input.json --blocks 2 > "$HOME/change.json" || result=$?
test "$result" = 2
(cd "$HOME/change" && sha256sum ${replayFiles.join(' ')})
./drone mapping:plan --config examples/survey-offset.json > "$HOME/offset-plan.json"
(cd "$HOME" && sha256sum offset-plan.json)
result=0
./drone mapping:register examples/mixed-colour/route.json examples/mixed-colour/campaign.json "$HOME/maps" > "$HOME/mixed.json" || result=$?
test "$result" = 2
cd "$HOME/maps"
sha256sum manifest.json
set -- $(sha256sum manifest.json)
cd "$HOME"/drone-bench.*/drone-farm-linux-arm64-*
result=0
./drone farming:scout "$HOME/maps" "$1" 3000 "$HOME/scout" > "$HOME/scout.json" || result=$?
test "$result" = 2
(cd "$HOME/scout" && sha256sum survey.csv blind/checks.csv)
result=0
./drone farming:bench examples "$HOME/board" --pi-health > "$HOME/board.out" 2>"$HOME/board.err" || result=$?
test "$result" = 1
test ! -s "$HOME/board.out"
test ! -e "$HOME/board"
grep -q "Pi bench failed" "$HOME/board.err"
work="$HOME/full-resolution"
mkdir "$work"
./drone mapping:register /transfer/route.json /transfer/campaign.json "$work/maps"
set -- $(sha256sum "$work/maps/manifest.json")
test "$1" = "${surveyFiles['maps/manifest.json']}"
./drone farming:scout "$work/maps" "$1" 1796172801000 "$work/scout"
cd "$work"
cat scout/report.json
sha256sum ${Object.keys(surveyFiles).join(' ')}
grep -qx "oom_kill 0" /proc/vmstat
'
echo PI-PAGES-COMPLETE
`

try {
  const kernelBytes = readFileSync(kernel)
  assert.equal(digest(kernelBytes), kernelSha256, 'Unexpected Pi kernel')
  writeFileSync(join(scratch, 'Image'), gunzipSync(kernelBytes))
  const transfer = join(scratch, 'transfer')
  mkdirSync(transfer, { mode: 0o755 })
  chmodSync(transfer, 0o755)
  for (const ext of ['.tar.gz', '.sh']) {
    const target = join(transfer, label + ext)
    copyFileSync(resolve(directory, label + ext), target)
    chmodSync(target, 0o644)
  }

  const installer = readFileSync(join(transfer, label + '.sh'))
  assert.equal(digest(installer), installerSha256, 'Installer digest mismatch')
  const archiveSha256 = digest(readFileSync(join(transfer, label + '.tar.gz')))
  assert.equal(installer.toString(), farmInstaller(label, archiveSha256), 'Installer and archive must match')
  const original = JSON.parse(readFileSync(packageReceipt, 'utf8'))
  assert.equal(original.build.revision, revision)
  assert.equal(original.archiveSha256, archiveSha256)
  assert.equal(original.installerSha256, installerSha256)
  writeFileSync(join(scratch, 'init'), init, { mode: 0o755 })
  const container = await run('docker', 'create', '--pull=never', '--network=none', '--platform=linux/arm64', image)
  assert.match(container, /^[a-f0-9]{64}$/)
  try { await run('docker', 'export', '-o', 'root.tar', container) }
  finally { await run('docker', 'rm', container) }
  // No Docker calls remain. The builder VM can release its memory before QEMU starts.
  console.error('Debian filesystem exported. Docker is no longer needed.')
  Bun.gc(true)
  const pngBytes = generateSurvey(transfer, resolve('examples'))
  for (const file of ['route.json', 'campaign.json', 'frame-0.png', 'frame-1.png', 'frame-2.png'])
    chmodSync(join(transfer, file), 0o644)
  await run('bsdtar', '--format=newc', '--uid', '0', '--gid', '0', '-cf', 'root.cpio', '@root.tar', 'init', 'transfer')
  // Release the builder’s image and archive buffers before allocating guest RAM.
  Bun.gc(true)
  const native = process.arch === 'arm64' && process.platform === 'darwin'
  const log = await run('qemu-system-aarch64', '-machine', native ? 'virt,accel=hvf' : 'virt,accel=tcg',
    '-cpu', native ? 'host' : 'max', '-m', String(memoryMiB), '-smp', '2', '-display', 'none', '-monitor', 'none',
    '-serial', 'stdio', '-nic', 'none', '-no-reboot', '-kernel', 'Image', '-initrd', 'root.cpio',
    '-append', 'console=ttyAMA0 quiet panic=1')
  const lines = log.split(/\r?\n/)
  assert(lines.includes('PI-PAGES-COMPLETE'), log.slice(-1500))
  const platform = lines.find(line => line.startsWith('PI-PAGES '))
  assert.match(platform ?? '', /^PI-PAGES \S+ aarch64 16384 1000$/)
  const totalKiB = Number(lines.find(line => line.startsWith('MemTotal:'))?.trim().split(/\s+/)[1])
  assert(Number.isSafeInteger(totalKiB) && totalKiB > 0 && totalKiB <= memoryMiB * 1024)
  const hashes = lines.filter(line => /^[a-f0-9]{64}  /.test(line))
  assert.equal(original.indexReplay.length, replayFiles.length)
  assert.match(original.offsetPlanSha256, /^[a-f0-9]{64}$/)
  const { map, survey, blank } = original.colourReplay
  assert.deepEqual(hashes, [...replayFiles.map((name, i) => original.indexReplay[i] + '  ' + name),
    original.offsetPlanSha256 + '  offset-plan.json', map + '  manifest.json', survey + '  survey.csv', blank + '  blind/checks.csv',
    ...Object.entries(surveyFiles).map(([file, hash]) => hash + '  ' + file)])
  const results = lines.filter(line => line.startsWith('{')).map(line => JSON.parse(line))
  assert(lines.includes('PI-BAND-REFUSAL-VERIFIED'))
  assert(lines.includes('PI-DRAW-REFUSAL-VERIFIED'))
  assert.equal(results.length, 9)
  const [bench, build, replay, comparison, walk, review, maps, scouting, report] = results
  // Pin the browser return independently of the guest's generated CSV.
  assert.equal(comparison.checksSha256, '2c78cc23e22eb7eb33d17085d837e14e04ff4913bd5515d2fac878e4b140ff0c')
  assert.equal(comparison.source, 'synthetic')
  assert.equal(comparison.task, 'pest')
  assert.equal(comparison.samples, 96)
  assert.equal(comparison.unchecked, 94)
  const { draw } = comparison
  assert.equal(draw.planSha256, '69eeef203483ecdd91cbab92bee8373cfc3065cf6a9cc534c71e36c5a02504dc')
  assert.equal(draw.extra, 0)
  assert.equal(draw.totals.samples, 2)
  assert.equal(draw.totals.unchecked, 0)
  assert.equal(draw.totals.misses, 1)
  assert.equal(draw.totals.bothGroupsChecked, false)
  assert.equal(draw.totals.errorBounds.falseAlarms, null)
  checkSurvey(maps, scouting, report)
  const fullResolution = {
    memoryMiB, totalKiB, swapKiB: 0, oomKills: 0, width, height, frames: 3, pngBytes,
    files: surveyFiles, pending: scouting.pending, treatmentAuthorized: scouting.treatmentAuthorized,
    hardwareVerified: false, cameraOpened: false,
  }
  assert.deepEqual(build, original.build)
  assert.deepEqual(bench, original.bench, 'The installed bench must reproduce the original package receipt')
  assert.equal(build.kind, 'farm-companion-bench-v1')
  assert.equal(build.revision, revision)
  assert.equal(bench.kind, 'offline-farm-bench-v1')
  assert.equal(bench.arch, 'arm64')
  assert.equal(bench.platform, 'linux')
  assert.equal(bench.bun, build.bun)
  assert.equal(bench.piHealth, undefined)
  assert.match(build.executableSha256, /^[a-f0-9]{64}$/)
  assert.equal(bench.executableSha256, build.executableSha256)
  assert(bench.standalone && bench.synthetic && bench.captures === 32 && bench.physicalFlightEnabled === false
    && bench.hardwareVerified === false && bench.waterEmitted === 0 && bench.verifiedFiles === 134 && bench.verifiedMapFiles === 21)
  assert.equal(replay.kind, 'farming-synthetic-collection-verification-summary')
  assert.equal(replay.attempt.manifestSha256, bench.attemptSha256)
  assert.equal(replay.record.dataset.manifestSha256, bench.datasetSha256)
  assert.equal(replay.verifiedDatasetFiles, bench.verifiedFiles)
  assert.equal(replay.record.outcome.captures, bench.captures)
  assert.equal(replay.record.outcome.status, 'completed')
  assert(replay.record.synthetic === true && replay.producerAuthenticated === false
    && replay.record.physicalFlightEnabled === false && replay.record.dispatchPerformed === false)
  assert(walk.status === 'partial' && walk.unresolved === 2 && review.prescriptionCreated === false)
  assert.deepEqual(review.sites.map((site: { decision: string }) => site.decision),
    ['review-irrigation', 'below-trigger', 'recheck', 'unavailable'])
  assert.deepEqual(review.sites[3].rechecks, [{ depthMm: 450, reasons: ['missing'] }])
  console.log(JSON.stringify({ platform, fullResolution, kernelSha256, image, revision, installerSha256, archiveSha256, draw, changedDrawRefused: true, boardProbeRefused: true, damagedBandRefused: true, restoredFiles: replay.verifiedDatasetFiles, colourReplay: original.colourReplay, indexReplay: original.indexReplay, offsetPlanSha256: original.offsetPlanSha256, bench, walk }))
}
finally { rmSync(scratch, { recursive: true, force: true }) }
