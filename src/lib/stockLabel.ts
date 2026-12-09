/** Label for the stock available shown on product detail (and cart errors). */
export function getAvailableStockLabel(stock: number, unit?: string | null): string {
  if (stock <= 0) return 'Sin stock'
  if (stock === 1) return 'Última unidad'
  const trimmed = unit?.trim()
  // Free-text units can't be pluralized reliably; only the default "unidad" is.
  const plural = !trimmed || trimmed.toLowerCase() === 'unidad' ? 'unidades' : trimmed
  return `${stock} ${plural} disponibles`
}

/** Message for when the customer asks for more units than the remaining available ones. */
export function getLimitedStockMessage(available: number, productName: string): string {
  if (available === 1) return `Solo queda 1 unidad disponible de "${productName}"`
  return `Solo hay ${available} unidades disponibles de "${productName}"`
}
