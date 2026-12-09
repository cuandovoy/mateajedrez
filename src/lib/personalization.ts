function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase()
}

// There is no flag in the schema for personalized products, so the category name
// ("Personalizados a láser", "Personalizado en cuero"...) is the only signal.
export function isPersonalizedCategoryName(name: string | null | undefined): boolean {
  if (!name) return false
  return normalize(name).startsWith('personalizado')
}

export function buildEngravingInquiryMessage(productName: string, url: string): string {
  return `Hola! Quiero consultar por un grabado para "${productName}" (${url})`
}
