import { createMavlinkSigning } from '../../../resources/functions/drone/drivers/signing'
import { openSigningStore } from '../../../resources/functions/drone/drivers/signing-store'
import { decodeDatagram, encodeFrameV2 } from '../../../resources/functions/drone/mavlink'

// Signs and verifies through a real store, then waits to be killed without a close.
const [, , path, incoming] = process.argv
const signing = createMavlinkSigning(openSigningStore(path!).link(2))
const heartbeat = Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3)
let last = ''
for (let i = 0; i < 40; i++) last = encodeFrameV2(0, heartbeat, i, 245, 191, signing).toHex()
const admitted = decodeDatagram(Uint8Array.fromHex(incoming!), signing).length
console.log(JSON.stringify({ last, admitted }))
setInterval(() => {}, 1000)
