import { BillerCheckoutPanel } from '@/components/features/BillerCheckoutPanel'
import { CheckoutSteps } from '@/components/features/CheckoutSteps'
import { Button } from '@/components/ui/Button'
import { StoreHours } from '@/components/features/StoreHours'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { Skeleton } from '@/components/ui/Skeleton'
import { buildCouponDiscountMetadata, calculateCouponDiscountAmount, normalizeCouponCode } from '@/lib/coupons'
import { useOrgPaymentMethods } from '@/hooks/useOrgPaymentMethods'
import { useOrgSettings } from '@/hooks/useOrgSettings'
import { useStorefrontBranch } from '@/hooks/useStorefrontBranch'
import { useCartGuard, checkCartItems } from '@/hooks/useCartGuard'
import { blockedReasonMessage, mapOrderItemsInsertError } from '@/lib/cartGuard'
import { BillerApiError, descargarPDFBlob } from '@/lib/biller'
import { emitirCFEDesdeOrden } from '@/lib/billerSaleService'
import { calculateSurchargedPricing, getSurchargePercent } from '@/lib/paymentSurcharge'
import { checkoutSchema, URUGUAY_DEPARTMENTS, type CheckoutFormData, type CheckoutFormInput, type DeliveryMethod, type ShippingAddress } from '@/lib/schemas'
import { clearCheckoutDraft, isCheckoutFormPristine, loadCheckoutDraft, saveCheckoutDraft } from '@/lib/checkoutDraft'
import { PICKUP_HINT, SHIPPING_HINT, STORE_ADDRESS } from '@/lib/storeLocation'
import { supabase } from '@/lib/supabase'
import { capitalizeFirst, cn, formatPrice, getEffectivePrice, getProductImageUrl, hasActiveDiscount } from '@/lib/utils'
import { useAuthStore } from '@/store/authStore'
import { useCartStore } from '@/store/cartStore'
import { usePublicStore } from '@/contexts/PublicStoreContext'
import { useToastStore } from '@/store/toastStore'
import type { CartItemWithProduct, Order, ProductImage } from '@/types'
import type { BillerConfig, CheckoutBillerState } from '@/types/biller'
import { BranchInventory, Customer } from '@/types/aliases'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowLeft, Banknote, CheckCircle2, ChevronDown, CreditCard, Landmark, Store, Truck } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useForm, type Resolver } from 'react-hook-form'
import { GoogleReCaptchaProvider, useGoogleReCaptcha } from 'react-google-recaptcha-v3'
import { Link, useNavigate } from 'react-router-dom'
import type { StoreCoupon } from '@/types'

// Icon map for known payment method keys
const PAYMENT_METHOD_ICONS: Record<string, React.ReactNode> = {
  cash: <Banknote className="h-5 w-5" />,
  transfer: <Landmark className="h-5 w-5" />,
  credit_card: <CreditCard className="h-5 w-5" />,
  paypal: <CreditCard className="h-5 w-5" />,
}

interface FulfillmentBranchCandidate {
  id: string
  name: string | null
  code: string | null
}

interface CouponSectionProps {
  isOpen: boolean
  onOpen: () => void
  onClose: () => void
  canClose: boolean
  couponCode: string
  couponLoading: boolean
  couponError: string | null
  couponSuccess: string | null
  coversTotal: boolean
  onCodeChange: (value: string) => void
  onApply: () => void
}

// El resumen se renderiza dos veces (mobile y desktop): los ids salen de useId para no duplicarse.
function CouponSection({
  isOpen, onOpen, onClose, canClose, couponCode, couponLoading, couponError, couponSuccess, coversTotal, onCodeChange, onApply,
}: CouponSectionProps) {
  const uid = useId()
  const formId = `${uid}-coupon-form`
  const inputId = `${uid}-coupon`
  return (
    <>
      <button
        type="button"
        onClick={isOpen ? (canClose ? onClose : undefined) : onOpen}
        aria-expanded={isOpen}
        aria-controls={formId}
        className="text-sm font-medium text-brand-cuero underline underline-offset-4 hover:text-brand-cuero-oscuro focus-ring rounded"
      >
        ¿Tenés un cupón?
      </button>
      {isOpen && (
        <form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault()
            onApply()
          }}
          className="space-y-2 rounded-lg border border-brand-line bg-brand-crema p-3"
        >
          <div>
            <label htmlFor={inputId} className="block text-xs font-semibold uppercase tracking-wide text-brand-tinta mb-1.5">
              Cupón de descuento
            </label>
            <div className="flex gap-2">
              <Input
                id={inputId}
                value={couponCode}
                onChange={(event) => onCodeChange(event.target.value)}
                placeholder="INGRESÁ TU CÓDIGO"
                autoComplete="off"
                spellCheck={false}
                className="uppercase"
              />
              <Button type="submit" variant="outline" disabled={couponLoading} className="shrink-0">
                {couponLoading ? 'Validando...' : 'Aplicar'}
              </Button>
            </div>
          </div>
          {couponError && <p className="text-sm text-red-600">{couponError}</p>}
          {couponSuccess && <p className="text-sm text-emerald-700">{couponSuccess}</p>}
          {coversTotal && (
            <p className="text-xs text-emerald-700">
              El cupón cubre el total de la orden. No necesitás pagar con Mercado Pago.
            </p>
          )}
        </form>
      )}
    </>
  )
}

function CheckoutInner() {
  const navigate = useNavigate()
  const settings = useOrgSettings()
  const { items, loading: cartLoading, hasFetched: cartFetched, getTotal, clearCart } = useCartStore()
  const { user } = useAuthStore()
  const { executeRecaptcha } = useGoogleReCaptcha()
  const { organization } = usePublicStore()
  const organizationId = organization.id
  const { methods: paymentMethods, loading: paymentMethodsLoading } = useOrgPaymentMethods(organizationId)
  const { show } = useToastStore()
  const checkoutFulfillmentMode = settings.checkout_fulfillment_mode === 'main' ? 'main' : 'auto'
  const checkoutExcludeIsolatedWarehouses = settings.checkout_exclude_isolated_warehouses !== false
  const { branchId: mainBranchId } = useStorefrontBranch(organizationId, checkoutExcludeIsolatedWarehouses)
  const { blockedItems } = useCartGuard(organizationId, items)
  const checkoutStockAllocationMode = settings.checkout_stock_allocation_mode === 'manual' ? 'manual' : 'immediate'
  const [loading, setLoading] = useState(false)
  const [paymentMethod, setPaymentMethod] = useState<string>('')
  const [couponCode, setCouponCode] = useState('')
  const [appliedCoupon, setAppliedCoupon] = useState<StoreCoupon | null>(null)
  const [couponLoading, setCouponLoading] = useState(false)
  const [couponError, setCouponError] = useState<string | null>(null)
  const [couponSuccess, setCouponSuccess] = useState<string | null>(null)
  const [couponOpen, setCouponOpen] = useState(false)
  const [billerConfig, setBillerConfig] = useState<BillerConfig | null>(null)
  const [billerState, setBillerState] = useState<CheckoutBillerState>({
    emitirCFE: false,
    tipoComprobante: 'ticket',
  })
  const [paymentMethodError, setPaymentMethodError] = useState<string | null>(null)

  const {
    register,
    handleSubmit: handleFormSubmit,
    setValue,
    getValues,
    watch,
    clearErrors,
    formState: { errors },
  } = useForm<CheckoutFormInput>({
    // El schema es una unión discriminada; RHF trabaja con la forma plana.
    resolver: zodResolver(checkoutSchema) as unknown as Resolver<CheckoutFormInput>,
    defaultValues: {
      deliveryMethod: 'shipping',
      fullName: '',
      email: '',
      phone: '',
      address: '',
      city: '',
    },
  })

  const restoredPaymentRef = useRef<string | null>(null)

  // Restaura el borrador (sessionStorage, por organización) solo si el formulario
  // sigue vacío. Declarado antes del efecto de guardado para que corra primero.
  useEffect(() => {
    const draft = loadCheckoutDraft(organizationId)
    if (!draft || !isCheckoutFormPristine(getValues())) return
    if (draft.deliveryMethod) setValue('deliveryMethod', draft.deliveryMethod)
    if (draft.fullName) setValue('fullName', draft.fullName)
    if (draft.phone) setValue('phone', draft.phone)
    if (draft.address) setValue('address', draft.address)
    if (draft.city) setValue('city', draft.city)
    if (draft.department) setValue('department', draft.department)
    if (draft.email && !getValues('email')) setValue('email', draft.email)
    // Si el método ya no está habilitado, el efecto de sincronización lo reemplaza.
    if (draft.paymentMethod) {
      restoredPaymentRef.current = draft.paymentMethod
      setPaymentMethod(draft.paymentMethod)
    }
  }, [organizationId, getValues, setValue])

  // Guardado con debounce de los campos no sensibles (nunca cupón ni recaptcha).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const persist = () => {
      if (orderPlacedRef.current) return
      saveCheckoutDraft(organizationId, { ...getValues(), paymentMethod })
    }
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(persist, 400)
    }
    const subscription = watch(schedule)
    schedule()
    return () => {
      subscription.unsubscribe()
      if (timer) clearTimeout(timer)
    }
  }, [organizationId, paymentMethod, watch, getValues])

  const deliveryMethod = watch('deliveryMethod')
  const isPickup = deliveryMethod === 'pickup'

  const selectDeliveryMethod = (method: DeliveryMethod) => {
    setValue('deliveryMethod', method)
    clearErrors(['address', 'city', 'department'])
  }

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [])

  // Si se llega a /checkout con el carrito vacío (refresh, back, sesión de
  // invitado expirada), redirige a /cart en vez de mostrar el formulario
  // completo con un resumen en $0. `cartFetched` evita el falso positivo
  // mientras PublicStoreHeader todavía no trajo el carrito (el store arranca
  // con items vacío y loading en false antes del primer fetch).
  // `orderPlacedRef` evita que el clearCart() post-orden dispare esta
  // redirección y compita con la navegación a la confirmación.
  const orderPlacedRef = useRef(false)
  useEffect(() => {
    if (cartFetched && !cartLoading && items.length === 0 && !orderPlacedRef.current) {
      navigate('/cart')
    }
  }, [cartFetched, cartLoading, items.length, navigate])

  // Cargar configuración de Biller si la org la tiene activa
  useEffect(() => {
    if (!organizationId) return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(supabase as any)
      .from('biller_config')
      .select('*')
      .eq('organization_id', organizationId)
      .maybeSingle()
      .then(({ data }: { data: BillerConfig | null }) => setBillerConfig(data))
  }, [organizationId])

  // Pre-fill email from user when logged in
  useEffect(() => {
    if (user?.email && !getValues('email')) {
      setValue('email', user.email)
    }
  }, [user?.email, getValues, setValue])

  // Sync payment method when enabled methods change
  useEffect(() => {
    const availableKeys = paymentMethods
      .filter((m) => !m.requires_cash_session || mainBranchId)
      .map((m) => m.key)
    const firstEnabled = paymentMethods.find((m) => !m.requires_cash_session)?.key ?? paymentMethods.find((m) => m.requires_cash_session && mainBranchId)?.key ?? paymentMethods[0]?.key ?? ''
    if (availableKeys.length > 0 && (!paymentMethod || !availableKeys.includes(paymentMethod))) {
      // Un método restaurado del borrador tiene prioridad si sigue habilitado.
      const restored = restoredPaymentRef.current
      restoredPaymentRef.current = null
      setPaymentMethod(restored && availableKeys.includes(restored) ? restored : firstEnabled)
    }
  }, [paymentMethods, mainBranchId, paymentMethod])

  const subtotal = getTotal()
  const discountTotal = appliedCoupon
    ? calculateCouponDiscountAmount(appliedCoupon.kind, appliedCoupon.amount, subtotal)
    : 0
  const finalTotal = Math.max(0, subtotal - discountTotal)
  const paymentMethodRequired = finalTotal > 0

  // Un cupón que cubre todo no se paga, así que no hay recargo que cobrar.
  const surchargePercent = finalTotal > 0 ? getSurchargePercent(paymentMethod) : 0
  const surchargedPricing = calculateSurchargedPricing({
    lines: items.map((item) => ({
      unitPrice: item.variant?.price ?? getEffectivePrice(item.product),
      quantity: item.quantity,
    })),
    percent: surchargePercent,
    coupon: appliedCoupon ? { kind: appliedCoupon.kind, value: appliedCoupon.amount } : null,
  })
  const surchargeAmount = surchargePercent > 0 ? surchargedPricing.surchargeAmount : 0
  const displayTotal = surchargePercent > 0 ? surchargedPricing.total : finalTotal
  const showCouponForm = couponOpen || appliedCoupon !== null || couponError !== null
  const selectedPaymentName = paymentMethods.find((m) => m.key === paymentMethod)?.name ?? null

  const fetchValidatedCoupon = async (normalizedCode: string): Promise<StoreCoupon | null> => {
    const rpcAttempts = [
      { p_organization_id: organizationId, p_code: normalizedCode },
      { organization_id: organizationId, code: normalizedCode },
    ]

    for (const [index, rpcArgs] of rpcAttempts.entries()) {
      const { data, error } = await supabase.rpc('validate_store_coupon' as never, rpcArgs as never)

      if (error) {
        if (index < rpcAttempts.length - 1) {
          continue
        }
        throw error
      }

      const coupon = Array.isArray(data) ? data[0] : data
      return (coupon ?? null) as StoreCoupon | null
    }

    return null
  }

  const handleApplyCoupon = async () => {
    const normalizedCode = normalizeCouponCode(couponCode)
    if (!normalizedCode) {
      setCouponError('Ingresá un código de cupón')
      setCouponSuccess(null)
      return
    }

    if (!organizationId) {
      setCouponError('No se pudo determinar la organización')
      setCouponSuccess(null)
      return
    }

    setCouponLoading(true)
    setCouponError(null)
    setCouponSuccess(null)

    try {
      const coupon = await fetchValidatedCoupon(normalizedCode)
      if (!coupon) {
        setCouponError('El cupón no es válido o ya venció')
        return
      }

      setAppliedCoupon(coupon)
      setCouponCode(coupon.code)
      setCouponSuccess(`Cupón ${coupon.code} aplicado`)
    } catch (error) {
      console.error('Error validating coupon:', error)
      setCouponError('No se pudo validar el cupón. Intentá nuevamente.')
    } finally {
      setCouponLoading(false)
    }
  }

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null)
    setCouponCode('')
    setCouponError(null)
    setCouponSuccess(null)
  }

  const validateStockForBranch = async (branchId: string): Promise<string[]> => {
    const stockIssues: string[] = []

    for (const item of items) {
      const cartItem = item as CartItemWithProduct & { product_id: string; quantity: number; variant_id?: string | null }

      if (cartItem.variant_id) {
        const { data: inventory, error: inventoryError }: { data: BranchInventory | null, error: Error | null } = await supabase
          .from('branch_inventory')
          .select('stock, variant_id, product_variants(id, name, is_active, product:products(id, name, is_active))')
          .eq('branch_id', branchId)
          .eq('variant_id', cartItem.variant_id)
          .maybeSingle()

        if (inventoryError || !inventory) {
          stockIssues.push(`Inventario no encontrado para "${item.product.name}"`)
          continue
        }

        const variant = (inventory as any).product_variants
        const product = variant?.product

        if (!product?.is_active || !variant?.is_active) {
          stockIssues.push(`Variante de "${item.product.name}" no está disponible`)
          continue
        }

        if (!settings.allow_negative_stock && inventory.stock < cartItem.quantity) {
          stockIssues.push(
            `Variante "${variant.name || item.product.name}": Stock disponible ${inventory.stock}, solicitado ${cartItem.quantity}`
          )
        }
      } else {
        const { data: hasVariants } = await supabase
          .from('product_variants')
          .select('id')
          .eq('product_id', cartItem.product_id)
          .eq('is_active', true)
          .limit(1)
          .maybeSingle()

        if (hasVariants) {
          stockIssues.push(`El producto "${item.product.name}" tiene variantes. Por favor, selecciona una variante específica.`)
          continue
        }

        const { data: inventory, error: inventoryError }: { data: BranchInventory | null, error: Error | null } = await supabase
          .from('branch_inventory')
          .select('stock, product_id, products(id, name, is_active)')
          .eq('branch_id', branchId)
          .eq('product_id', cartItem.product_id)
          .is('variant_id', null)
          .maybeSingle()

        if (inventoryError || !inventory) {
          stockIssues.push(`Inventario no encontrado para "${item.product.name}". Por favor, asegúrate de que el inventario esté configurado.`)
          continue
        }

        const product = (inventory as any).products
        if (!product?.is_active) {
          stockIssues.push(`Producto "${item.product.name}" no está disponible`)
          continue
        }

        if (!settings.allow_negative_stock && inventory.stock < cartItem.quantity) {
          stockIssues.push(
            `Producto "${item.product.name}": Stock disponible ${inventory.stock}, solicitado ${cartItem.quantity}`
          )
        }
      }
    }

    return stockIssues
  }

  const resolveFulfillmentBranch = async (): Promise<{
    branchId: string | null
    stockIssues: string[]
  }> => {
    if (!organizationId) {
      return { branchId: null, stockIssues: ['No se pudo determinar la organización.'] }
    }

    let branchesQuery = supabase
      .from('branches')
      .select('id, name, code')
      .eq('organization_id', organizationId)
      .eq('is_active', true)
      .order('created_at', { ascending: true })

    if (checkoutExcludeIsolatedWarehouses) {
      branchesQuery = branchesQuery.eq('is_isolated_warehouse', false)
    }

    const { data: branchesData, error: branchesError }: {
      data: FulfillmentBranchCandidate[] | null
      error: Error | null
    } = await branchesQuery

    if (branchesError) {
      console.error('Error fetching fulfillment branches:', branchesError)
      return { branchId: null, stockIssues: ['No se pudieron obtener las sucursales operativas.'] }
    }

    const branches = branchesData || []
    if (branches.length === 0) {
      return { branchId: null, stockIssues: ['No hay sucursales operativas habilitadas para esta organización.'] }
    }

    const orderedBranchIds: string[] = []
    const pushBranchId = (id: string | null) => {
      if (id && branches.some((branch) => branch.id === id) && !orderedBranchIds.includes(id)) {
        orderedBranchIds.push(id)
      }
    }

    pushBranchId(mainBranchId)
    branches
      .filter((branch) => branch.code === 'MAIN')
      .forEach((branch) => pushBranchId(branch.id))
    branches.forEach((branch) => pushBranchId(branch.id))

    let fallbackIssues: string[] = []
    let fallbackBranchName: string | null = null

    for (const branchId of orderedBranchIds) {
      const stockIssues = await validateStockForBranch(branchId)
      if (stockIssues.length === 0) {
        return { branchId, stockIssues: [] }
      }

      if (fallbackIssues.length === 0) {
        fallbackIssues = stockIssues
        fallbackBranchName = branches.find((branch) => branch.id === branchId)?.name || null
      }
    }

    if (fallbackIssues.length > 0 && fallbackBranchName) {
      return {
        branchId: null,
        stockIssues: [`No se encontró una sucursal con stock suficiente. Ejemplo (${fallbackBranchName}):`, ...fallbackIssues],
      }
    }

    return { branchId: null, stockIssues: fallbackIssues }
  }

  const onSubmit = async (formValues: CheckoutFormData) => {
    if (items.length === 0) {
      show('Tu carrito está vacío', 'error')
      navigate('/cart')
      return
    }

    const availableMethods = paymentMethods.filter((m) => !m.requires_cash_session || mainBranchId)
    const isPaymentMethodValid = !paymentMethodRequired || (
      availableMethods.length > 0 && !!paymentMethod && availableMethods.some((m) => m.key === paymentMethod)
    )
    if (!isPaymentMethodValid) {
      setPaymentMethodError('Seleccioná un método de pago')
      show('Selecciona un método de pago válido', 'error')
      return
    }
    setPaymentMethodError(null)

    // reCAPTCHA v3 validation
    if (executeRecaptcha) {
      try {
        const token = await executeRecaptcha('checkout')
        const { data: captchaResult, error: captchaError } = await supabase.functions.invoke('validate-recaptcha', {
          body: { token },
        })
        if (captchaError || !captchaResult?.success || (captchaResult.score !== null && captchaResult.score < 0.5)) {
          show('Verificación de seguridad fallida. Por favor intentá de nuevo.', 'error')
          return
        }
      } catch (error) {
        console.error('Error during reCAPTCHA validation:', error)
        // Si falla la verificación por error de red/config, se bloquea la orden
        show('No se pudo completar la verificación de seguridad. Revisá tu conexión.', 'error')
        return
      }
    }

    setLoading(true)

    try {
      // Re-validate against current product flags BEFORE creating the order: the SaaS
      // triggers reject order_items of hidden / "consultar disponibilidad" products,
      // and by then the orders row already exists (guests cannot delete it).
      const blocked = await checkCartItems(organizationId, items)
      if (blocked.length > 0) {
        show(
          `Algunos productos de tu carrito no se pueden comprar online: ${blocked.map((b) => capitalizeFirst(b.name)).join(', ')}. Volvé al carrito y quitalos para continuar.`,
          'error'
        )
        return
      }

      let fulfillmentBranchId: string | null = null
      let stockIssues: string[] = []

      if (checkoutFulfillmentMode === 'main') {
        if (!mainBranchId) {
          stockIssues = ['No se pudo determinar la sucursal principal configurada para checkout.']
        } else {
          stockIssues = await validateStockForBranch(mainBranchId)
          if (stockIssues.length === 0) {
            fulfillmentBranchId = mainBranchId
          }
        }
      } else {
        const resolved = await resolveFulfillmentBranch()
        fulfillmentBranchId = resolved.branchId
        stockIssues = resolved.stockIssues
      }

      if (!fulfillmentBranchId) {
        show(
          `Problemas de stock:\n${stockIssues.join('\n')}\n\nPor favor, actualiza tu carrito.`,
          'error'
        )
        return
      }

      const pricingSubtotal = getTotal()
      const pricingDiscountTotal = appliedCoupon
        ? calculateCouponDiscountAmount(appliedCoupon.kind, appliedCoupon.amount, pricingSubtotal)
        : 0
      const pricingTotal = Math.max(0, pricingSubtotal - pricingDiscountTotal)
      const orderPaymentMethod = paymentMethod || null
      const appliedSurchargePercent = pricingTotal > 0 ? getSurchargePercent(paymentMethod) : 0
      const orderPricing = calculateSurchargedPricing({
        lines: items.map((item) => ({
          unitPrice: item.variant?.price ?? getEffectivePrice(item.product),
          quantity: item.quantity,
        })),
        percent: appliedSurchargePercent,
        coupon: appliedCoupon ? { kind: appliedCoupon.kind, value: appliedCoupon.amount } : null,
      })
      const contactInfo: ShippingAddress = {
        fullName: formValues.fullName,
        email: formValues.email,
        phone: formValues.phone,
        delivery_method: formValues.deliveryMethod,
        // `state` mirrors `department`: the order notification emails (SaaS migration 147) read `state`.
        ...(formValues.deliveryMethod === 'shipping'
          ? { address: formValues.address, city: formValues.city, department: formValues.department, state: formValues.department }
          : {}),
        ...(appliedSurchargePercent > 0
          ? { payment_surcharge: { method: 'mercadopago', percent: appliedSurchargePercent, amount: orderPricing.surchargeAmount, base_subtotal: pricingSubtotal, coupon_amount: pricingDiscountTotal } }
          : {}),
      }
      // El cliente guarda solo su última dirección real: un retiro no la pisa
      // y delivery_method es propio de cada orden.
      const customerAddress: ShippingAddress = { ...contactInfo }
      delete customerAddress.delivery_method
      delete customerAddress.state
      delete customerAddress.payment_surcharge
      const customerAddressUpdate = formValues.deliveryMethod === 'shipping' ? { address: customerAddress } : {}

      if (!organizationId) {
        show('No se pudo determinar la organización. Por favor, inicia sesión o recarga la página.', 'error')
        setLoading(false)
        return
      }

      // Create order - user_id can be null for guest orders
      // branch_id is required for multi-branch support
      const orderData = {
        organization_id: organizationId,
        user_id: user?.id || null,
        customer_id: null, // Will be set after creating customer
        subtotal_before_discount: pricingSubtotal,
        discount_total: pricingDiscountTotal,
        discount_metadata: appliedCoupon
          ? buildCouponDiscountMetadata(
              // La DB resta el cupón del subtotal recargado: un cupón fijo se escala para que el total sea (S - cupón) x 1.10.
              orderPricing.couponValue !== null ? { ...appliedCoupon, amount: orderPricing.couponValue } : appliedCoupon,
              orderPricing.dbDiscountTotal,
            )
          : null,
        total: pricingTotal,
        status: (checkoutStockAllocationMode === 'manual' ? 'pending_allocation' : 'pending') as Order['status'],
        shipping_address: contactInfo,
        payment_method: orderPaymentMethod,
        branch_id: fulfillmentBranchId, // Auto-assigned to a branch that can fulfill this order
      } as any

      // Create or get customer (scoped by org) — matcheado por email, que es
      // ahora obligatorio y única clave de identidad del cliente (antes era
      // por teléfono, ver migración 142_customers_unique_email.sql: dos
      // clientes distintos pueden compartir teléfono, no email).
      let customer: Customer | null = null

      const lookupCustomerByEmail = async (): Promise<Customer | null> => {
        const { data } = await supabase
          .from('customers')
          .select('*')
          .eq('organization_id', organizationId)
          .eq('email', formValues.email)
          .maybeSingle()
        return data as Customer | null
      }

      const existingCustomer = await lookupCustomerByEmail()

      if (existingCustomer) {
        customer = existingCustomer
        const needsUpdate =
          (user?.id && !existingCustomer.user_id) ||
          formValues.fullName !== existingCustomer.full_name ||
          formValues.phone !== existingCustomer.phone
        if (needsUpdate) {
          const { data: updatedCustomer } = await supabase
            .from('customers')
            .update({
              ...(user?.id && !existingCustomer.user_id ? { user_id: user.id } : {}),
              full_name: formValues.fullName,
              phone: formValues.phone,
              ...customerAddressUpdate,
            } as never)
            .eq('id', existingCustomer.id)
            .select()
            .single()
          if (updatedCustomer) customer = updatedCustomer as Customer
        }
      } else {
        const { data: newCustomer, error: customerError } = await supabase
          .from('customers')
          .insert({
            organization_id: organizationId,
            user_id: user?.id || null,
            email: formValues.email,
            full_name: formValues.fullName,
            phone: formValues.phone,
            address: formValues.deliveryMethod === 'shipping' ? customerAddress : null,
            is_active: true,
          } as never)
          .select()
          .single()

        if (customerError) {
          // Duplicate key: customer exists but RLS blocked the initial SELECT
          // (guest can't see customers with user_id IS NOT NULL, or migration not applied)
          // Re-query to get the existing customer ID and proceed
          if ((customerError as any).code === '23505') {
            const retryCustomer = await lookupCustomerByEmail()
            if (retryCustomer) {
              customer = retryCustomer
            } else {
              throw new Error('Ya existe un cliente con ese email para esta organización.')
            }
          } else {
            throw customerError
          }
        } else {
          customer = newCustomer
        }
      }

      // Update orderData with customer_id
      orderData.customer_id = customer.id

      const { data: order, error: orderError } = await supabase
        .from('orders')
        .insert(orderData)
        .select()
        .single()

      if (orderError || !order) throw orderError || new Error('Failed to create order')

      // Create order items (include variant_id if available)
      const orderItems = items.map((item, index) => {
        const cartItem = item as CartItemWithProduct & { product_id: string; quantity: number; variant_id?: string | null }
        const price = item.variant?.price ?? getEffectivePrice(item.product)
        // La DB recalcula el total desde base_unit_price: el recargo de Mercado Pago solo puede viajar ahí.
        const surcharged = appliedSurchargePercent > 0
          ? { base_unit_price: orderPricing.unitPrices[index] }
          : {}
        return {
          order_id: (order as { id: string }).id,
          product_id: cartItem.product_id,
          variant_id: cartItem.variant_id || null,
          quantity: cartItem.quantity,
          price: appliedSurchargePercent > 0 ? orderPricing.unitPrices[index] : price,
          ...surcharged,
        }
      })

      const { error: itemsError } = await supabase
        .from('order_items')
        .insert(orderItems as any)

      if (itemsError) {
        // Check if it's a stock error
        if (itemsError.message?.includes('Insufficient stock') || itemsError.message?.includes('Inventory entry not found')) {
          show(
            'Algunos productos ya no tienen stock disponible. Por favor, actualiza tu carrito.',
            'error'
          )
          // Refresh cart
          window.location.reload()
          return
        }
        const friendlyMessage = mapOrderItemsInsertError(itemsError)
        if (friendlyMessage) {
          show(friendlyMessage, 'error')
          return
        }
        throw itemsError
      }

      // Totals can be rewritten by DB triggers after the items insert (tax-applying orgs),
      // so the payment amount must come from the stored order, not from the client sum.
      const { data: storedOrder } = await supabase
        .from('orders')
        .select('total')
        .eq('id', (order as { id: string }).id)
        .maybeSingle()
      const storedTotal = typeof storedOrder?.total === 'number' ? storedOrder.total : pricingTotal

      // -----------------------------------------------------------------------
      // Mercado Pago: create preference and redirect — skip remaining steps
      // -----------------------------------------------------------------------
      if (paymentMethod === 'mercadopago' && pricingTotal > 0) {
        const fnUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-mp-preference`
        const { data: { session } } = await supabase.auth.getSession()
        const mpRes = await fetch(fnUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session?.access_token ?? import.meta.env.VITE_SUPABASE_ANON_KEY}`,
          },
          body: JSON.stringify({
            order_id:        (order as { id: string }).id,
            organization_id: organizationId,
          }),
        })

        if (!mpRes.ok) {
          const err = await mpRes.json().catch(() => ({}))
          throw new Error((err as { error?: string }).error ?? 'Error al iniciar el pago con Mercado Pago')
        }

        const { init_point } = await mpRes.json() as { init_point: string }

        orderPlacedRef.current = true
        clearCheckoutDraft(organizationId)
        await clearCart()
        // Redirect to MP checkout — MP will redirect back to order-confirmation
        window.location.href = init_point
        return
      }

      // Create order_payment record
      // If payment is cash, link it to the open cash session for this branch
      const selectedMethod = paymentMethods.find((m) => m.key === paymentMethod)
      let cashSessionId: string | null = null
      if (selectedMethod?.requires_cash_session) {
        // Find open cash session for this branch
        const { data: openSession } = await supabase
          .from('cash_sessions')
          .select('id')
          .eq('branch_id', fulfillmentBranchId)
          .is('closed_at', null)
          .maybeSingle()

        if (openSession) {
          cashSessionId = (openSession as { id: string }).id
        }
      }

      if (orderPaymentMethod) {
        const { error: paymentError } = await supabase
          .from('order_payments')
          .insert({
            order_id: (order as { id: string }).id,
            payment_method: orderPaymentMethod,
            amount: storedTotal,
            cash_session_id: cashSessionId,
          } as any)

        if (paymentError) {
          console.error('Error creating order payment:', paymentError)
          // Don't fail the order if payment record fails, but log it
        } else if (cashSessionId) {
          // Update expected_amount for the cash session
          // Calculate: opening_amount + sum of cash payments
          const { data: sessionData } = await supabase
            .from('cash_sessions')
            .select('opening_amount')
            .eq('id', cashSessionId)
            .maybeSingle()

          const { data: paymentsData } = await supabase
            .from('order_payments')
            .select('amount')
            .eq('cash_session_id', cashSessionId)
            .eq('payment_method', orderPaymentMethod)

          if (sessionData) {
            const session = sessionData as { opening_amount: number }
            const payments = (paymentsData || []) as Array<{ amount: number }>
            const cashPaymentsTotal = payments.reduce(
              (sum, p) => sum + p.amount,
              0
            )
            const newExpectedAmount = (session.opening_amount || 0) + cashPaymentsTotal

            await supabase
              .from('cash_sessions')
              .update({ expected_amount: newExpectedAmount } as never)
              .eq('id', cashSessionId)
          }
        }
      }

      // Emitir CFE si el operador lo activó y la org tiene Biller configurado
      if (billerState.emitirCFE && billerConfig) {
        try {
          const orderItemsForBiller = items.map((item) => ({
            product_id: item.product_id,
            variant_id: item.variant_id || null,
            quantity: item.quantity,
            price: item.variant?.price ?? getEffectivePrice(item.product),
            name: item.product.name,
          }))

          const { pdfBlob } = await emitirCFEDesdeOrden(
            billerConfig,
            {
              id: (order as { id: string }).id,
              organization_id: organizationId!,
              payment_method: orderPaymentMethod,
              items: orderItemsForBiller,
            },
            billerState,
          )

          descargarPDFBlob(pdfBlob, `cfe-${(order as { id: string }).id}.pdf`)
          show('Comprobante electrónico emitido correctamente', 'success')
        } catch (billerErr) {
          // La orden ya se guardó — no se revierte.
          // El operador puede reintentar desde el historial.
          const msg = billerErr instanceof BillerApiError
            ? `Biller error ${billerErr.status}: el comprobante no pudo emitirse.`
            : 'El comprobante electrónico no pudo emitirse.'
          console.error('Error emitiendo CFE:', billerErr)
          show(`Orden confirmada. ${msg} Podés reintentarlo desde el historial.`, 'error')
        }
      }

      // Clear cart
      orderPlacedRef.current = true
      clearCheckoutDraft(organizationId)
      await clearCart()

      show('¡Orden creada exitosamente!', 'success')

      // Navigate to order confirmation
      navigate(`/order-confirmation/${(order as { id: string }).id}`)
    } catch (error) {
      console.error('Error creating order:', error)
      show('Error al crear la orden. Por favor, intenta nuevamente.', 'error')
    } finally {
      setLoading(false)
    }
  }

  const summaryContent = (
    <>
              <div className="space-y-3">
                {items.map((item) => {
                  const unitPrice = item.variant?.price ?? getEffectivePrice(item.product)
                  const imgUrl = getProductImageUrl(
                    item.product as typeof item.product & { product_images?: ProductImage[] },
                    item.variant?.image_url ?? null
                  )
                  return (
                    <div key={item.id} className="flex items-start gap-3">
                      {imgUrl ? (
                        <img
                          src={imgUrl}
                          alt={capitalizeFirst(item.product.name)}
                          className="w-16 h-16 object-cover rounded flex-shrink-0"
                        />
                      ) : (
                        <div className="w-16 h-16 rounded bg-brand-crema flex-shrink-0" />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-brand-tinta line-clamp-2">
                          {capitalizeFirst(item.product.name)}
                        </p>
                        {item.variant && (
                          <p className="text-xs text-brand-muted">{item.variant.name}</p>
                        )}
                        <p className="text-xs text-brand-muted">
                          Cantidad: {item.quantity}
                        </p>
                        <div className="mt-0.5">
                          {!item.variant && hasActiveDiscount(item.product) && (
                            <p className="text-xs text-brand-muted line-through leading-none">
                              {formatPrice(item.product.price * item.quantity, settings)}
                            </p>
                          )}
                          <p
                            className="text-sm font-semibold"
                            style={{ color: 'var(--org-primary-color, #705931)' }}
                          >
                            {formatPrice(unitPrice * item.quantity, settings)}
                          </p>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
              <div className="border-t pt-4 space-y-3">
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between text-brand-muted">
                    <span>Subtotal</span>
                    <span>{formatPrice(subtotal, settings)}</span>
                  </div>
                  {appliedCoupon && discountTotal > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span className="flex items-center gap-2">
                        Cupón {appliedCoupon.code}
                        <button
                          type="button"
                          onClick={handleRemoveCoupon}
                          className="text-xs font-medium underline underline-offset-2 hover:text-emerald-900"
                        >
                          Quitar
                        </button>
                      </span>
                      <span>-{formatPrice(discountTotal, settings)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-brand-muted">
                    <span>{isPickup ? 'Retiro en local' : 'Envío'}</span>
                    <span>{isPickup ? 'Sin costo' : 'Se paga al recibir'}</span>
                  </div>
                  {surchargeAmount > 0 && (
                    <div className="flex justify-between text-brand-muted">
                      <span>Recargo Mercado Pago ({surchargePercent}%)</span>
                      <span>+{formatPrice(surchargeAmount, settings)}</span>
                    </div>
                  )}
                  <div className="flex justify-between font-heading text-lg font-semibold pt-2 border-t border-dashed border-brand-line">
                    <span>A pagar hoy</span>
                    <span>{formatPrice(displayTotal, settings)}</span>
                  </div>
                </div>
                <CouponSection
                  isOpen={showCouponForm}
                  onOpen={() => setCouponOpen(true)}
                  onClose={() => setCouponOpen(false)}
                  canClose={appliedCoupon === null && couponError === null}
                  couponCode={couponCode}
                  couponLoading={couponLoading}
                  couponError={couponError}
                  couponSuccess={couponSuccess}
                  coversTotal={finalTotal === 0 && discountTotal > 0}
                  onCodeChange={(value) => {
                    setCouponCode(value)
                    setCouponError(null)
                    setCouponSuccess(null)
                  }}
                  onApply={() => void handleApplyCoupon()}
                />
              </div>
    </>
  )

  if (!cartFetched) {
    return (
      <div className="container-custom py-8">
        <CheckoutSteps currentStep="checkout" />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Skeleton className="h-96 w-full rounded-md lg:col-span-2" />
          <Skeleton className="h-64 w-full rounded-md" />
        </div>
      </div>
    )
  }

  return (
    <div className="container-custom py-8">
      <CheckoutSteps currentStep="checkout" />
      <Button
        variant="ghost"
        onClick={() => navigate('/cart')}
        className="mb-6"
      >
        <ArrowLeft className="h-4 w-4 mr-2" />
        Volver al carrito
      </Button>

      <h1 className="brand-title text-2xl md:text-3xl mb-4">Finalizar Compra</h1>

      {!isPickup && (
        <div className="mb-6 flex items-start gap-3 rounded-lg border border-brand-algarrobo/40 bg-brand-crema px-4 py-3 text-sm text-brand-tinta">
          <Truck className="h-5 w-5 shrink-0 mt-0.5" />
          <p>Los productos tienen una demora de entrega de 3 a 5 días hábiles.</p>
        </div>
      )}
      {isPickup && <div className="mb-8" />}

      {blockedItems.length > 0 && (
        <div role="alert" className="mb-8 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <p className="font-medium">Hay productos que no se pueden comprar online:</p>
          <ul className="mt-1 list-disc pl-5">
            {blockedItems.map((b) => (
              <li key={b.itemId}>
                {capitalizeFirst(b.name)}: {blockedReasonMessage(b.reason)}
              </li>
            ))}
          </ul>
          <Link to="/cart" className="mt-2 inline-block font-medium underline">Volver al carrito</Link>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 lg:gap-8">
        {/* Order Summary — collapsible on mobile, sticky card on desktop */}
        <div className="lg:col-span-1">
          <details className="group rounded-md border border-brand-line bg-white lg:hidden">
            <summary className="flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
              <span className="flex flex-col">
                <span className="font-heading text-xs font-semibold uppercase tracking-[0.14em] text-brand-tinta">
                  Resumen de la orden
                </span>
                <span className="text-sm text-brand-muted">
                  {items.length} {items.length === 1 ? 'producto' : 'productos'} · tocá para ver el detalle
                </span>
              </span>
              <span className="flex items-center gap-2">
                <span className="flex flex-col items-end">
                  <span className="text-xs text-brand-muted">A pagar hoy</span>
                  <span className="font-heading text-base font-semibold text-brand-tinta">
                    {formatPrice(displayTotal, settings)}
                  </span>
                </span>
                <ChevronDown className="h-5 w-5 text-brand-muted transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
              </span>
            </summary>
            <div className="space-y-5 border-t border-brand-line px-4 py-4">{summaryContent}</div>
          </details>
          <Card className="sticky top-24 hidden lg:block">
            <CardHeader>
              <CardTitle>Resumen de la Orden</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {summaryContent}
            </CardContent>
          </Card>
        </div>

        {/* Contact & Payment Form */}
        <div className="lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Datos de Contacto</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleFormSubmit((values) => onSubmit(values as CheckoutFormData))} className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div>
                    <label htmlFor="checkout-fullName" className="block text-sm font-medium text-brand-tinta mb-1.5">
                      Nombre Completo <span className="text-red-500">*</span>
                    </label>
                    <Input
                      id="checkout-fullName"
                      type="text"
                      autoComplete="name"
                      aria-invalid={errors.fullName ? true : undefined}
                      aria-describedby={errors.fullName ? 'checkout-fullName-error' : undefined}
                      {...register('fullName')}
                      className={errors.fullName ? 'border-red-500' : ''}
                    />
                    {errors.fullName && (
                      <p id="checkout-fullName-error" className="text-sm text-red-600 mt-1.5">{errors.fullName.message}</p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="checkout-email" className="block text-sm font-medium text-brand-tinta mb-1.5">
                      Email <span className="text-red-500">*</span>
                    </label>
                    <Input
                      id="checkout-email"
                      type="email"
                      autoComplete="email"
                      aria-label="Email"
                      aria-invalid={errors.email ? true : undefined}
                      aria-describedby={errors.email ? 'checkout-email-error' : undefined}
                      {...register('email')}
                      placeholder="tu@email.com"
                      className={errors.email ? 'border-red-500' : ''}
                    />
                    {errors.email && (
                      <p id="checkout-email-error" className="text-sm text-red-600 mt-1.5">{errors.email.message}</p>
                    )}
                    <p className="text-sm text-brand-muted mt-1.5">
                      Te identifica como cliente y te avisamos el estado de tu orden
                    </p>
                  </div>
                </div>

                <div>
                  <label htmlFor="checkout-phone" className="block text-sm font-medium text-brand-tinta mb-1.5">
                    Teléfono <span className="text-red-500">*</span>
                  </label>
                  <Input
                    id="checkout-phone"
                    type="tel"
                    autoComplete="tel"
                    aria-label="Teléfono"
                    aria-invalid={errors.phone ? true : undefined}
                    aria-describedby={errors.phone ? 'checkout-phone-error' : undefined}
                    {...register('phone')}
                    placeholder="099 123 456"
                    className={errors.phone ? 'border-red-500' : ''}
                  />
                  {errors.phone && (
                    <p id="checkout-phone-error" className="text-sm text-red-600 mt-1.5">{errors.phone.message}</p>
                  )}
                </div>

                {/* Delivery method */}
                <div className="mt-2 border-t border-brand-line pt-6">
                  <label id="checkout-delivery-label" className="block font-heading text-sm font-semibold uppercase tracking-[0.14em] text-brand-tinta mb-3">
                    Cómo querés recibir tu pedido <span className="text-red-500">*</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-labelledby="checkout-delivery-label">
                    {([
                      { value: 'shipping', title: 'Envío a domicilio', hint: SHIPPING_HINT, icon: <Truck className="h-5 w-5" /> },
                      { value: 'pickup', title: 'Retiro en local', hint: PICKUP_HINT, icon: <Store className="h-5 w-5" /> },
                    ] as const).map((opt) => {
                      const selected = deliveryMethod === opt.value
                      return (
                        <label
                          key={opt.value}
                          className={`flex min-h-[64px] items-start gap-3 p-4 border-2 rounded-lg cursor-pointer transition-colors sm:items-center sm:gap-4 ${
                            selected ? '' : 'border-brand-line hover:bg-brand-crema'
                          }`}
                          style={
                            selected
                              ? {
                                  borderColor: 'var(--org-primary-color, #705931)',
                                  backgroundColor: 'color-mix(in srgb, var(--org-primary-color, #705931) 15%, white)',
                                  color: 'var(--org-primary-color, #705931)',
                                }
                              : undefined
                          }
                        >
                          <input
                            type="radio"
                            name="deliveryMethod"
                            value={opt.value}
                            checked={selected}
                            onChange={() => selectDeliveryMethod(opt.value)}
                            className="mt-1 w-5 h-5 focus:ring-[var(--org-primary-color,#705931)] shrink-0 sm:mt-0"
                            style={{ accentColor: 'var(--org-primary-color, #705931)' }}
                          />
                          <span className={`shrink-0 mt-0.5 sm:mt-0 ${selected ? '' : 'text-brand-muted'}`}>{opt.icon}</span>
                          <div className="flex-1 min-w-0">
                            <p className="font-medium text-brand-tinta">{opt.title}</p>
                            <p className="text-sm text-brand-muted">{opt.hint}</p>
                          </div>
                        </label>
                      )
                    })}
                  </div>

                  {isPickup ? (
                    <div className="mt-4 flex items-start gap-3 rounded-lg border border-brand-algarrobo/40 bg-brand-crema px-4 py-3 text-sm text-brand-tinta">
                      <Store className="h-5 w-5 shrink-0 mt-0.5" />
                      <div className="min-w-0 space-y-4">
                        <p>
                          El retiro se realiza en el local <strong>Mate Ajedrez</strong>: {STORE_ADDRESS}.
                          Te notificaremos cuando el pedido esté listo para retirar.
                        </p>
                        <StoreHours />
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 space-y-4">
                      <div>
                        <Input
                          id="checkout-address"
                          type="text"
                          autoComplete="street-address"
                          aria-label="Dirección"
                          placeholder="Calle y número, apto/casa"
                          aria-invalid={errors.address ? true : undefined}
                          aria-describedby={errors.address ? 'checkout-address-error' : undefined}
                          {...register('address')}
                          className={errors.address ? 'border-red-500' : ''}
                        />
                        {errors.address && (
                          <p id="checkout-address-error" className="text-sm text-red-600 mt-1.5">{errors.address.message}</p>
                        )}
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <Input
                            id="checkout-city"
                            type="text"
                            autoComplete="address-level2"
                            aria-label="Ciudad"
                            placeholder="Ciudad"
                            aria-invalid={errors.city ? true : undefined}
                            aria-describedby={errors.city ? 'checkout-city-error' : undefined}
                            {...register('city')}
                            className={errors.city ? 'border-red-500' : ''}
                          />
                          {errors.city && (
                            <p id="checkout-city-error" className="text-sm text-red-600 mt-1.5">{errors.city.message}</p>
                          )}
                        </div>

                        <div>
                          <select
                            id="checkout-department"
                            aria-label="Departamento"
                            autoComplete="address-level1"
                            defaultValue=""
                            aria-invalid={errors.department ? true : undefined}
                            aria-describedby={errors.department ? 'checkout-department-error' : undefined}
                            {...register('department')}
                            className={cn(
                              'w-full min-h-[44px] px-4 py-2 border rounded-lg bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-cuero focus-visible:border-transparent transition-colors',
                              errors.department ? 'border-red-500 focus-visible:ring-red-500' : 'border-brand-line'
                            )}
                          >
                            <option value="" disabled>Departamento</option>
                            {URUGUAY_DEPARTMENTS.filter((dept) => dept !== 'Paysandú').map((dept) => (
                              <option key={dept} value={dept}>{dept}</option>
                            ))}
                          </select>
                          {errors.department && (
                            <p id="checkout-department-error" className="text-sm text-red-600 mt-1.5">{errors.department.message}</p>
                          )}
                        </div>
                      </div>

                      <p className="text-sm text-brand-muted">
                        ¿Estás en Paysandú?{' '}
                        <button
                          type="button"
                          onClick={() => selectDeliveryMethod('pickup')}
                          className="font-medium text-brand-cuero underline underline-offset-2 hover:text-brand-cuero-oscuro"
                        >
                          Elegí Retiro en local
                        </button>
                      </p>
                    </div>
                  )}
                </div>

                {/* Payment Method Selection */}
                <div className="mt-2 border-t border-brand-line pt-6">
                  <label className="block font-heading text-sm font-semibold uppercase tracking-[0.14em] text-brand-tinta mb-3">
                    Método de Pago {paymentMethodRequired && <span className="text-red-500">*</span>}
                  </label>
                  {!paymentMethodRequired && discountTotal > 0 && (
                    <div className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
                      El cupón cubre el total de la orden. Elegir un método de pago es opcional.
                    </div>
                  )}
                  <div className="space-y-3">
                    {paymentMethodsLoading ? (
                      <>
                        <Skeleton className="h-[72px] w-full rounded-lg" />
                        <Skeleton className="h-[72px] w-full rounded-lg" />
                      </>
                    ) : paymentMethods.filter((m) => !m.requires_cash_session || mainBranchId).length === 0 ? (
                      <p className="text-sm text-brand-muted rounded-lg border border-brand-line p-4">
                        Esta tienda no configuró ningún método de pago disponible. Contactanos para coordinar tu compra.
                      </p>
                    ) : paymentMethods
                      .filter((m) => !m.requires_cash_session || mainBranchId)
                      .map((m) => {
                        const iconUrl = (m.config as any)?.icon_url as string | undefined
                        const icon = iconUrl
                          ? <img src={iconUrl} alt={m.name} className="h-5 w-auto object-contain" />
                          : (PAYMENT_METHOD_ICONS[m.key] ?? <CreditCard className="h-5 w-5" />)

                        return (
                          <label
                            key={m.id}
                            className={`flex min-h-[64px] items-start gap-3 p-4 border-2 rounded-lg cursor-pointer transition-colors sm:items-center sm:gap-4 ${
                              paymentMethod === m.key ? '' : 'border-brand-line hover:bg-brand-crema'
                            }`}
                            style={
                              paymentMethod === m.key
                                ? {
                                    borderColor: 'var(--org-primary-color, #705931)',
                                    backgroundColor: 'color-mix(in srgb, var(--org-primary-color, #705931) 15%, white)',
                                    color: 'var(--org-primary-color, #705931)',
                                  }
                                : undefined
                            }
                          >
                            <input
                              type="radio"
                              name="paymentMethod"
                              value={m.key}
                              checked={paymentMethod === m.key}
                              onChange={(e) => { setPaymentMethod(e.target.value); setPaymentMethodError(null) }}
                              className="mt-1 w-5 h-5 focus:ring-[var(--org-primary-color,#705931)] shrink-0 sm:mt-0"
                              style={{ accentColor: 'var(--org-primary-color, #705931)' }}
                            />
                            <span className={`shrink-0 mt-0.5 sm:mt-0 ${paymentMethod === m.key ? '' : 'text-brand-muted'}`}>
                              {icon}
                            </span>
                            <div className="flex-1 min-w-0">
                              <p className="font-medium text-brand-tinta">{m.name}</p>
                              <p className="text-sm text-brand-muted">
                                {m.requires_cash_session && mainBranchId
                                  ? 'Disponible solo en tienda física'
                                  : 'Realizá el pago según las instrucciones'}
                              </p>
                              {m.key === 'mercadopago' && finalTotal > 0 && (
                                <p className="mt-0.5 text-xs font-medium text-brand-muted">
                                  Pagar con Mercado Pago tiene un recargo del {getSurchargePercent('mercadopago')}%.
                                </p>
                              )}
                            </div>
                          </label>
                        )
                      })}
                  </div>
                  {paymentMethodError && (
                    <p className="text-sm text-red-600 mt-2">{paymentMethodError}</p>
                  )}
                </div>

                <div className="flex items-start gap-2 pt-2">
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-[#46602B]" />
                  <p className="text-sm text-brand-muted">
                    Tus datos serán guardados para futuras compras
                  </p>
                </div>

                {/* Panel CFE — solo visible si la org tiene Biller configurado */}
                {billerConfig && (
                  <BillerCheckoutPanel
                    config={billerConfig}
                    onChange={setBillerState}
                  />
                )}

                <div
                  className="mt-6 space-y-1 rounded-md border border-brand-line bg-brand-crema px-4 py-3 text-sm text-brand-tinta"
                >
                  <p>
                    <span className="text-brand-muted">Entrega: </span>
                    {isPickup ? 'Retiro en local, sin costo' : 'Envío, se paga al recibir'}
                  </p>
                  {selectedPaymentName && (
                    <p>
                      <span className="text-brand-muted">Pago: </span>
                      {selectedPaymentName}
                    </p>
                  )}
                  {surchargeAmount > 0 && (
                    <p>
                      <span className="text-brand-muted">Recargo Mercado Pago ({surchargePercent}%): </span>
                      +{formatPrice(surchargeAmount, settings)}
                    </p>
                  )}
                  <p aria-live="polite" aria-atomic="true" className="font-heading font-semibold">
                    <span className="font-normal text-brand-muted">A pagar hoy: </span>
                    {formatPrice(displayTotal, settings)}
                  </p>
                </div>
                <Button
                  type="submit"
                  className="w-full mt-3 min-h-[48px]"
                  disabled={loading}
                  isLoading={loading}
                >
                  {loading ? 'Procesando...' : `Confirmar pedido · ${formatPrice(displayTotal, settings)}`}
                </Button>
                <p className="text-sm text-brand-muted text-center leading-relaxed">
                  Al realizar tu pedido aceptás nuestros{' '}
                  <Link to="/legal/terminos" target="_blank" className="underline hover:text-brand-muted">
                    Términos y Condiciones
                  </Link>{' '}
                  y nuestra{' '}
                  <Link to="/legal/privacidad" target="_blank" className="underline hover:text-brand-muted">
                    Política de Privacidad
                  </Link>
                  .
                </p>
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}

export function Checkout() {
  const siteKey = import.meta.env.VITE_RECAPTCHA_SITE_KEY ?? ''
  return (
    <GoogleReCaptchaProvider reCaptchaKey={siteKey}>
      <CheckoutInner />
    </GoogleReCaptchaProvider>
  )
}
