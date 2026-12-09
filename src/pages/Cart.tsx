import { CheckoutSteps } from '@/components/features/CheckoutSteps'
import { ProductCard } from '@/components/features/ProductCard'
import { Button } from '@/components/ui/Button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card'
import { supabase } from '@/lib/supabase'
import { useOrgSettings } from '@/hooks/useOrgSettings'
import { useStoreProducts } from '@/hooks/usePublicProducts'
import { useStorefrontBranch } from '@/hooks/useStorefrontBranch'
import { useCartGuard } from '@/hooks/useCartGuard'
import { blockedReasonMessage } from '@/lib/cartGuard'
import { useToastStore } from '@/store/toastStore'
import { capitalizeFirst, cn, formatPrice, getProductImageUrl, hasActiveDiscount, getEffectivePrice } from '@/lib/utils'
import { getProductStock } from '@/lib/stock'
import { getAvailableStockLabel } from '@/lib/stockLabel'
import { useAuthStore } from '@/store/authStore'
import { useCartStore } from '@/store/cartStore'
import { usePublicStore } from '@/contexts/PublicStoreContext'
import { PICKUP_HINT } from '@/lib/storeLocation'
import { Product, ProductImage } from '@/types'
import { BranchInventory, ProductVariant } from '@/types/aliases'
import { AlertTriangle, Minus, Plus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'

const SUGGESTED_PRODUCTS_COUNT = 5

interface CartQuantityInputProps {
  quantity: number
  min: number
  max: number
  onCommit: (value: number) => void
}

// Input editable de cantidad — complementa los botones +/- existentes.
// El valor se confirma (dispara onCommit → updateQuantity) al perder foco o
// con Enter, nunca en cada tecla, para no disparar un update por cada dígito.
function CartQuantityInput({ quantity, min, max, onCommit }: CartQuantityInputProps) {
  const [value, setValue] = useState(String(quantity))

  useEffect(() => {
    setValue(String(quantity))
  }, [quantity])

  const commit = () => {
    const parsed = parseInt(value, 10)
    if (Number.isNaN(parsed)) {
      setValue(String(quantity))
      return
    }
    const clamped = Math.min(Math.max(parsed, min), max)
    setValue(String(clamped))
    if (clamped !== quantity) onCommit(clamped)
  }

  return (
    <input
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      className="w-14 h-9 text-center font-semibold border border-brand-line rounded-lg focus:outline-none focus:ring-2 transition-shadow"
      style={{ '--tw-ring-color': 'var(--org-primary-color, #705931)' } as React.CSSProperties}
      aria-label="Cantidad"
    />
  )
}

function CartContent() {
  const navigate = useNavigate()
  const { organization } = usePublicStore()
  const settings = useOrgSettings()
  const { items, loading, fetchCart, updateQuantity, removeWithUndo, getTotal } = useCartStore()
  const { user } = useAuthStore()
  const organizationId = organization.id
  const [stockWarnings, setStockWarnings] = useState<Record<string, { available: number; requested: number }>>({})
  const { branchId: mainBranchId } = useStorefrontBranch(organizationId, true)
  const { blockedItems } = useCartGuard(organizationId, items)
  const blockedByItemId = useMemo(() => new Map(blockedItems.map((b) => [b.itemId, b])), [blockedItems])
  const [itemStocks, setItemStocks] = useState<Record<string, number>>({}) // item.id -> stock

  const { data: storeProductsData } = useStoreProducts(organizationId)

  const suggestedProducts = useMemo(() => {
    const products = storeProductsData?.products ?? []
    const stockByProduct = storeProductsData?.stockByProduct ?? {}
    const cartProductIds = new Set(items.map((item) => item.product_id))

    // Máximo un producto por categoría — mismo criterio que "Productos
    // destacados" del home (PublicStore.tsx) para no repetir la misma
    // categoría varias veces seguidas.
    const seenCategoryIds = new Set<string>()
    const result: { product: (typeof products)[number]; stock: number }[] = []

    for (const product of products) {
      if (result.length >= SUGGESTED_PRODUCTS_COUNT) break
      if ((stockByProduct[product.id] ?? 0) <= 0 || cartProductIds.has(product.id)) continue

      if (product.category_id) {
        if (seenCategoryIds.has(product.category_id)) continue
        seenCategoryIds.add(product.category_id)
      }

      result.push({ product, stock: stockByProduct[product.id] })
    }

    return result
  }, [storeProductsData, items])

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [])

  useEffect(() => {
    fetchCart(organizationId)
  }, [user, fetchCart, organizationId])

  useEffect(() => {
    // Validate stock when items change and branch is loaded
    if (items.length > 0 && mainBranchId) {
      validateStock()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, mainBranchId])

  const validateStock = async () => {
    if (!mainBranchId) return

    try {
      const warnings: Record<string, { available: number; requested: number }> = {}
      
      for (const item of items) {
        if (item.variant_id) {
          // Validate variant stock from branch_inventory
          const { data: inventory, error: inventoryError }: { data: BranchInventory | null, error: Error | null } = await supabase
            .from('branch_inventory')
            .select('stock, variant_id, product_variants(id, is_active)')
            .eq('branch_id', mainBranchId)
            .eq('variant_id', item.variant_id)
            .maybeSingle()
          
          if (!inventoryError && inventory) {
            const variant = (inventory as BranchInventory & { product_variants?: { id: string; is_active: boolean } | null }).product_variants
            if (inventory.stock < item.quantity || !variant?.is_active) {
              warnings[item.id] = {
                available: inventory.stock,
                requested: item.quantity,
              }
            }
          }
        } else {
          // For products without variants, try to find default variant
          const { data: defaultVariant }: { data: ProductVariant | null, error: Error | null } = await supabase
            .from('product_variants')
            .select('id')
            .eq('product_id', item.product_id)
            .like('sku', '%-DEFAULT')
            .eq('is_active', true)
            .limit(1)
            .maybeSingle()

          if (defaultVariant) {
            // Check inventory for default variant
            const { data: inventory, error: inventoryError }: { data: BranchInventory | null, error: Error | null } = await supabase
              .from('branch_inventory')
              .select('stock, variant_id, product_variants(id, is_active)')
              .eq('branch_id', mainBranchId)
              .eq('variant_id', defaultVariant.id)
              .maybeSingle()

            if (!inventoryError && inventory) {
              const variant = (inventory as BranchInventory & { product_variants?: { id: string; is_active: boolean } | null }).product_variants
              if (inventory.stock < item.quantity || !variant?.is_active) {
                warnings[item.id] = {
                  available: inventory.stock,
                  requested: item.quantity,
                }
              }
            }
          } else {
            // Fallback: check product-level inventory (edge case)
            const { data: inventory, error: inventoryError }: { data: BranchInventory | null, error: Error | null } = await supabase
              .from('branch_inventory')
              .select('stock, product_id, products(id, is_active)')
              .eq('branch_id', mainBranchId)
              .eq('product_id', item.product_id)
              .maybeSingle()

            if (!inventoryError && inventory) {
              const product = (inventory as BranchInventory & { products?: { id: string; is_active: boolean } | null }).products
              if (inventory.stock < item.quantity || !product?.is_active) {
                warnings[item.id] = {
                  available: inventory.stock,
                  requested: item.quantity,
                }
              }
            }
          }
        }
      }

      setStockWarnings(warnings)
      
      // Also fetch and store actual stock for display
      const stockMap: Record<string, number> = {}
      for (const item of items) {
        try {
          const stock = await getProductStock(item.product_id, item.variant_id || null, mainBranchId)
          stockMap[item.id] = stock
        } catch (error) {
          console.error('Error fetching stock for cart item:', item.id, error)
          stockMap[item.id] = 0
        }
      }
      setItemStocks(stockMap)
    } catch (error) {
      console.error('Error validating stock:', error)
    }
  }

  const handleCheckout = () => {
    if (blockedItems.length > 0) {
      useToastStore.getState().show('Quitá del carrito los productos no disponibles para continuar.', 'error')
      return
    }
    navigate('/checkout')
  }

  const suggestedSection = suggestedProducts.length > 0 && (
    <div className="mt-12">
      <h2 className="brand-title text-xl md:text-2xl mb-6">
        También te puede interesar
      </h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 md:gap-5">
        {suggestedProducts.map(({ product, stock }, index) => (
          <div
            key={product.id}
            className="animate-fade-in-up"
            style={{ animationDelay: `${Math.min(index * 35, 260)}ms` }}
          >
            <ProductCard product={product} stock={stock} />
          </div>
        ))}
      </div>
    </div>
  )

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div
          className="animate-spin rounded-full h-12 w-12 border-b-2"
          style={{ borderColor: 'var(--org-primary-color, #705931)' }}
        ></div>
      </div>
    )
  }

  if (items.length === 0) {
    return (
      <div className="container-custom py-8">
        <Card>
          <CardContent className="py-12 text-center">
            <p className="text-brand-muted text-lg mb-4">Tu carrito está vacío</p>
            <Button onClick={() => navigate('/')}>
              Continuar Comprando
            </Button>
          </CardContent>
        </Card>
        {suggestedSection}
      </div>
    )
  }

  return (
    <div className="container-custom py-8">
      <CheckoutSteps currentStep="cart" />
      <h1 className="brand-title text-2xl md:text-3xl mb-8">Carrito de Compras</h1>
      
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-4">
          {items.map((item) => {
            const stockWarning = stockWarnings[item.id]
            const hasStockIssue = stockWarning && stockWarning.available < stockWarning.requested
            const blocked = blockedByItemId.get(item.id)
            
            return (
              <Card key={item.id} className={cn((hasStockIssue || blocked) && 'border-yellow-300 border-2')}>
                <CardContent className="p-6">
                  {blocked && (
                    <div role="alert" className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg flex items-start space-x-2">
                      <AlertTriangle className="h-5 w-5 text-red-700 flex-shrink-0 mt-0.5" />
                      <p className="text-sm text-red-700">{blockedReasonMessage(blocked.reason)}</p>
                    </div>
                  )}
                  {hasStockIssue && (
                    <div className="mb-4 p-3 bg-brand-crema border border-brand-algarrobo/40 rounded-lg flex items-start space-x-2">
                      <AlertTriangle className="h-5 w-5 text-brand-tinta flex-shrink-0 mt-0.5" />
                      <div className="flex-1">
                        <p className="text-sm font-medium text-brand-tinta">
                          Stock insuficiente
                        </p>
                        <p className="text-xs text-brand-tinta mt-1">
                          Disponible: {stockWarning.available}, Solicitado: {stockWarning.requested}
                        </p>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                    {/* Image and Product Info */}
                    <div className="flex items-start space-x-4 flex-1 min-w-0">
                      {(() => {
                        // Get product image URL with priority: variant image > product images > legacy image_url
                        const productWithImages = item.product as Product & { product_images?: ProductImage[] }
                        const imageUrl = getProductImageUrl(
                          productWithImages,
                          item.variant?.image_url || null
                        )
                        
                        return (
                          <div className="flex-shrink-0 w-20 h-20 md:w-24 md:h-24 bg-brand-crema rounded-lg overflow-hidden border border-brand-line">
                            {imageUrl ? (
                              <img
                                src={imageUrl}
                                alt={capitalizeFirst(item.product.name)}
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  // Fallback to placeholder if image fails
                                  const target = e.target as HTMLImageElement
                                  target.src = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="100" height="100"%3E%3Crect fill="%23e5e7eb" width="100" height="100"/%3E%3Ctext x="50%25" y="50%25" text-anchor="middle" dy=".3em" fill="%239ca3af" font-family="Arial" font-size="12"%3ESin imagen%3C/text%3E%3C/svg%3E'
                                }}
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center bg-brand-crema text-brand-muted text-xs text-center p-2">
                                Sin imagen
                              </div>
                            )}
                          </div>
                        )
                      })()}
                      <div className="flex-1 min-w-0">
                        <h3 className="text-base sm:text-lg font-semibold text-brand-tinta">
                          {capitalizeFirst(item.product.name)}
                        </h3>
                        {item.variant && (
                          <div className="mt-1 space-y-1">
                            {item.variant.name && (
                              <p className="text-sm text-brand-muted font-medium">
                                {capitalizeFirst(item.variant.name)}
                              </p>
                            )}
                            {item.variant.attributes && typeof item.variant.attributes === 'object' && (
                              <div className="flex flex-wrap gap-2">
                                {Object.entries(item.variant.attributes as Record<string, string>).map(([key, value]) => (
                                  <span key={key} className="text-xs bg-brand-crema text-brand-muted px-2 py-1 rounded">
                                    {key}: {value}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                        {item.quantity > 1 && (
                          <div className="mt-2">
                            {!item.variant && hasActiveDiscount(item.product) && (
                              <p className="text-xs text-brand-muted line-through leading-none">
                                {formatPrice(item.product.price, settings)}
                              </p>
                            )}
                            <p className="text-sm" style={{ color: 'var(--org-primary-color, #705931)' }}>
                              {formatPrice(item.variant?.price ?? getEffectivePrice(item.product), settings)} c/u
                            </p>
                          </div>
                        )}
                        {itemStocks[item.id] !== undefined && itemStocks[item.id] > 0 && (
                          <p className="text-xs text-brand-muted mt-1">
                            {getAvailableStockLabel(itemStocks[item.id], item.variant?.unit || item.product.unit)}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Quantity Controls and Actions */}
                    <div className="flex items-center justify-between sm:justify-end gap-4 sm:gap-6">
                      <div className="flex items-center space-x-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => updateQuantity(item.id, item.quantity - 1).catch(() => {})}
                          disabled={item.quantity <= 1}
                          aria-label="Disminuir cantidad"
                        >
                          <Minus className="h-4 w-4" />
                        </Button>
                        <CartQuantityInput
                          quantity={item.quantity}
                          min={1}
                          max={itemStocks[item.id] ?? item.quantity}
                          onCommit={(newQuantity) => updateQuantity(item.id, newQuantity).catch(() => {})}
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => updateQuantity(item.id, item.quantity + 1).catch(() => {})}
                          disabled={item.quantity >= (itemStocks[item.id] ?? 0)}
                          aria-label="Aumentar cantidad"
                        >
                          <Plus className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="flex flex-col items-end sm:items-end gap-2">
                        <p className="text-base sm:font-heading text-lg font-semibold text-brand-tinta">
                          {formatPrice((item.variant?.price ?? getEffectivePrice(item.product)) * item.quantity, settings)}
                        </p>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => removeWithUndo(item.id).catch(() => {})}
                          className="text-red-600 hover:text-red-700 hover:bg-red-50"
                          aria-label="Eliminar producto del carrito"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>

        <div>
          <Card>
            <CardHeader>
              <CardTitle>Resumen</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex justify-between">
                <span className="text-brand-muted">Subtotal</span>
                <span className="font-semibold">{formatPrice(getTotal(), settings)}</span>
              </div>
              <div>
                <div className="flex justify-between gap-4">
                  <span className="text-brand-muted">Envío</span>
                  <span className="text-right text-sm text-brand-muted">Se paga al recibir</span>
                </div>
                <p className="mt-1 text-xs text-brand-muted">Lo cobra la agencia de envíos. Retiro en local: {PICKUP_HINT}.</p>
              </div>
              <div className="border-t pt-4">
                <div className="flex justify-between font-heading text-lg font-semibold">
                  <span>Total de productos</span>
                  <span>{formatPrice(getTotal(), settings)}</span>
                </div>
                <p className="mt-1 text-xs text-brand-muted">Mercado Pago suma un 10% al pagar.</p>
              </div>
              {blockedItems.length > 0 && (
                <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg">
                  <p className="text-sm text-red-700">
                    Hay productos en tu carrito que no se pueden comprar online. Quitalos para continuar.
                  </p>
                </div>
              )}
              {Object.keys(stockWarnings).length > 0 && (
                <div className="p-3 bg-brand-crema border border-brand-algarrobo/40 rounded-lg">
                  <p className="text-sm text-brand-tinta">
                    ⚠️ Algunos productos tienen problemas de stock. Por favor, actualiza las cantidades.
                  </p>
                </div>
              )}
              <Button
                className="w-full"
                onClick={handleCheckout}
                disabled={Object.keys(stockWarnings).length > 0 || blockedItems.length > 0}
              >
                Continuar a datos y pago
              </Button>
              <Link
                to="/products"
                className="block text-center text-sm font-medium text-brand-cuero underline underline-offset-4 hover:text-brand-cuero-oscuro focus-ring rounded"
              >
                Seguir comprando
              </Link>
            </CardContent>
          </Card>
        </div>
      </div>

      {suggestedSection}
    </div>
  )
}

export function Cart() {
  return <CartContent />
}
