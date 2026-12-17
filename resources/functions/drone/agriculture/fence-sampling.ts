// Decide on whole columns before rounding either endpoint for display.
export function minimumLossColumns(lengthMm: number, width: number, minSpanMm: number) {
  return Math.ceil(minSpanMm * width / lengthMm)
}
