/**
 * Audited deep plain-data resource & safety validator shared across evidence
 * and dataset boundaries. Rejects cycles, non-plain prototypes, symbols,
 * inherited/non-enumerable keys, accessors, sparse arrays, SharedArrayBuffer,
 * and shadowed TypedArray getters before cloning or serialization.
 */

export interface PlainDataLimits {
  maxNodes: number
  maxDepth: number
  maxWireBytes?: number
  maxMetadataBytes?: number
  maxRawBytes?: number
  maxStringLength?: number
  maxKeyLength?: number
  maxArrayLength?: number
  maxObjectKeys?: number
  allowBigInt?: boolean
  allowTypedArrays?: 'none' | 'uint8' | 'uint8-uint16'
  maxTypedArrayLength?: (value: Uint8Array | Uint16Array) => number
  /** Count JSON-serialized wire bytes of TypedArray elements as numeric arrays. */
  countTypedArrayWireBytes?: boolean
  /** Mark keys whose child arrays represent raw raster pixels for `maxRawBytes` accounting. */
  isRasterKey?: (key: string) => boolean
  /** Fast path for dense arrays produced directly by `JSON.parse`. */
  parsed?: boolean
  onError: (reason: string) => never
}

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype)
const typedLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'length')!.get!
const typedBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer')!.get!
const typedByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength')!.get!

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
}

/** Validate a closed plain record with exact own enumerable data keys, never invoking accessors. */
export function expectPlainRecord(value: unknown, keys: readonly string[], onError: (reason?: string) => never): Record<string, unknown> {
  if (!isPlainRecord(value)) onError('expected plain record')
  const own = Reflect.ownKeys(value)
  if (own.length !== keys.length) onError('unexpected record keys')
  const descriptors = Object.getOwnPropertyDescriptors(value)
  const result: Record<string, unknown> = {}
  for (const key of keys) {
    if (key === '__proto__' || !Object.hasOwn(descriptors, key)) onError('invalid record property')
    const descriptor = descriptors[key]
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) onError('invalid record property')
    Object.defineProperty(result, key, { value: descriptor.value, enumerable: true, writable: true, configurable: true })
  }
  return result
}

/**
 * The same check, but the copy keeps the order the fields came in. Use it where a recorded digest covers the copy as
 * JSON: another key order would make an older recording fail its own check.
 */
export function expectPlainRecordAsGiven(value: unknown, keys: readonly string[], onError: (reason?: string) => never): Record<string, unknown> {
  const given = isPlainRecord(value) ? Object.keys(value) : []
  const exact = given.length === keys.length && given.every(key => keys.includes(key))
  return expectPlainRecord(value, exact ? given : keys, onError)
}

/** Reject lone UTF-16 surrogates before UTF-8 encoding. */
export function assertWellFormedUtf16(text: string, onError: () => never): void {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const low = text.charCodeAt(++index)
      if (!(low >= 0xDC00 && low <= 0xDFFF)) onError()
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) onError()
  }
}

/** Exact JSON UTF-8 byte length of a string without allocating an encoded string. */
export function quotedJsonBytes(value: string): number {
  let bytes = 2
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if (c === 34 || c === 92 || c === 8 || c === 9 || c === 10 || c === 12 || c === 13) bytes += 2
    else if (c < 32) bytes += 6
    else if (c < 128) bytes++
    else if (c < 2048) bytes += 2
    else if (c >= 0xD800 && c <= 0xDBFF && value.charCodeAt(i + 1) >= 0xDC00 && value.charCodeAt(i + 1) <= 0xDFFF) { bytes += 4; i++ }
    else if (c >= 0xD800 && c <= 0xDFFF) bytes += 6
    else bytes += 3
  }
  return bytes
}

export function validatePlainData(input: unknown, limits: PlainDataLimits): void {
  const {
    maxNodes,
    maxDepth,
    maxWireBytes = Infinity,
    maxMetadataBytes = Infinity,
    maxRawBytes = Infinity,
    maxStringLength = 4096,
    maxKeyLength = 4096,
    maxArrayLength = 262144,
    maxObjectKeys = 262144,
    allowBigInt = false,
    allowTypedArrays = 'none',
    maxTypedArrayLength,
    countTypedArrayWireBytes = true,
    isRasterKey,
    parsed = false,
    onError,
  } = limits

  let nodes = 0, wire = 0, metadata = 0, raw = 0
  const ancestors = new Set<object>()

  if (parsed) {
    for (const _key in Array.prototype) onError('inherited recording fields')
  }

  function add(n: number, raster: boolean) {
    wire += n
    if (!raster) metadata += n
    if (wire > maxWireBytes || metadata > maxMetadataBytes) onError('recording or metadata resource bound')
  }

  function visit(v: unknown, depth: number, raster: boolean): void {
    if (++nodes > maxNodes || depth > maxDepth) onError('recording structure resource bound')
    if (v === null) { add(4, raster); return }
    if (typeof v === 'boolean') { add(v ? 4 : 5, raster); return }
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) onError('non-finite number')
      add(String(v).length, raster)
      return
    }
    if (typeof v === 'bigint') {
      if (!allowBigInt) onError('unsupported bigint value')
      if (v < 0n || v > 0xFFFFFFFFFFFFFFFFn) onError('uint64 diagnostic range')
      add(v.toString().length + 25, raster)
      return
    }
    if (typeof v === 'string') {
      if (v.length > maxStringLength) onError('oversized text')
      add(quotedJsonBytes(v), raster)
      return
    }
    const isExactUint8 = v instanceof Uint8Array && Object.getPrototypeOf(v) === Uint8Array.prototype
    const isExactUint16 = v instanceof Uint16Array && Object.getPrototypeOf(v) === Uint16Array.prototype
    if ((allowTypedArrays === 'uint8' && isExactUint8)
      || (allowTypedArrays === 'uint8-uint16' && (isExactUint8 || isExactUint16))) {
      for (const key of ['length', 'buffer', 'byteLength', 'byteOffset', 'toJSON', 'valueOf', 'toString', 'constructor', 'set', 'subarray', 'slice']) {
        if (Object.getOwnPropertyDescriptor(v, key)) onError('shadowed raster accessors')
      }
      if (Object.getOwnPropertySymbols(v).length) onError('symbolic raster fields')
      if (typeof SharedArrayBuffer !== 'undefined' && typedBuffer.call(v) instanceof SharedArrayBuffer) onError('shared image memory')
      const length = typedLength.call(v) as number
      if (maxTypedArrayLength && length > maxTypedArrayLength(v)) onError('raster resource bound')
      raw += typedByteLength.call(v) as number
      if (raw > maxRawBytes) onError('raw image resource bound')
      // Avoid materializing millions of decimal index strings on large Pi 5 rasters.
      if (length <= 4096 && Object.getOwnPropertyNames(v).length !== length) onError('extra raster properties')
      if (countTypedArrayWireBytes) {
        add(2, true)
        for (let i = 0; i < length; i++) {
          const val = v[i]!
          const digits = val < 10 ? 1 : val < 100 ? 2 : val < 1000 ? 3 : val < 10000 ? 4 : 5
          add((i ? 1 : 0) + digits, true)
        }
      }
      return
    }
    if (Array.isArray(v) || isPlainRecord(v)) {
      const array = Array.isArray(v)
      if (array && Object.getPrototypeOf(v) !== Array.prototype) onError('array prototype')
      if (ancestors.has(v)) onError('cyclic recording')
      if (array && v.length > maxArrayLength) onError('array resource bound')
      if (array && raster) {
        raw += v.length * 2
        if (raw > maxRawBytes) onError('raw image resource bound')
      }
      if (parsed && array) {
        add(2 + Math.max(0, v.length - 1), raster)
        for (let i = 0; i < v.length; i++) visit(v[i], depth + 1, raster)
        return
      }
      if (Object.getOwnPropertySymbols(v).length) onError('symbolic recording fields')
      ancestors.add(v)
      add(2, raster)
      let count = 0
      for (const key in v) {
        if (!Object.hasOwn(v, key)) onError('inherited recording fields')
        const descriptor = Object.getOwnPropertyDescriptor(v, key)!
        if (!('value' in descriptor)) onError('accessors are unsupported')
        if (array && key !== String(count)) onError('sparse or extended numeric array')
        if (++count > (array ? maxArrayLength : maxObjectKeys)) onError(array ? 'array resource bound' : 'object resource bound')
        if (!array && key.length > maxKeyLength) onError('field name resource bound')
        add((count > 1 ? 1 : 0) + (array ? 0 : quotedJsonBytes(key) + 1), raster)
        visit(descriptor.value, depth + 1, raster || (!array && Boolean(isRasterKey?.(key))))
      }
      if (array && count !== v.length) onError('sparse numeric array')
      for (const key of Object.getOwnPropertyNames(v)) {
        if (!(array && key === 'length') && !Object.getOwnPropertyDescriptor(v, key)!.enumerable) {
          onError('non-enumerable recording fields')
        }
      }
      ancestors.delete(v)
      return
    }
    onError('unsupported memory, prototype or recording value')
  }

  visit(input, 0, false)
}
