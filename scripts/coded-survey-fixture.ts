// Full 5 by 5 OpenCV reference rasters including their dark border.
export const faces = [0x33080, 0x411c0, 0x62140, 0x40940, 0x30880, 0x3140, 0x338c0, 0x309c0,
  0x62080, 0x10040, 0x13980, 0x53080, 0x1880, 0x42900, 0x10800, 0x73000,
  0x71980, 0x13800, 0x60840, 0x52880, 0x11000, 0x31100, 0x900, 0x180,
  0x73140, 0x20100, 0x71000, 0x1140, 0x42080, 0x11980, 0x200c0, 0x53040]

export function render(words: number[], angle = 0, mode: 'clear' | 'blur' | 'glare' | 'occluded' = 'clear') {
  const width = words.length * 80, height = 80
  const data = new Uint8ClampedArray(4 * width * height).fill(255)
  const c = Math.cos(angle), s = Math.sin(angle)
  function sample(x: number, y: number) {
    const dx = (x % 80) - 39.5, dy = y - 39.5
    const u = Math.floor((dx * c + dy * s) / 8 + 2.5), v = Math.floor((dy * c - dx * s) / 8 + 2.5)
    if (Math.min(u, v) < 0 || Math.max(u, v) > 4) return 255
    if (mode === 'glare' && dx > 0) return 255
    if (mode === 'occluded' && dx < 0) return 55
    return (words[Math.floor(x / 80)]! >> (24 - v * 5 - u)) & 1 ? 235 : 40
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let value = sample(x, y)
    if (mode === 'blur') {
      let total = 0
      for (let i = -10; i <= 10; i++) total += sample(x + i, y)
      value = total / 21
    }
    const offset = 4 * (y * width + x)
    data.fill(value, offset, offset + 3)
  }
  return { width, height, data }
}
