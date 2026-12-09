interface PriceRange {
  min: string
  max: string
}

interface PriceRangeInputsProps {
  value: PriceRange
  onChange: (value: PriceRange) => void
}

const inputClass =
  'w-full h-10 pl-7 pr-3 border border-brand-line rounded-full text-sm focus:outline-none focus:ring-2 focus:ring-brand-cuero focus:border-brand-cuero bg-white'

export function PriceRangeInputs({ value, onChange }: PriceRangeInputsProps) {
  return (
    <>
      <div className="relative flex-1 min-w-0 md:flex-none md:w-28">
        <span aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-brand-muted pointer-events-none">$</span>
        <input
          type="number"
          inputMode="numeric"
          min={0}
          placeholder="Desde"
          aria-label="Precio desde (UYU)"
          value={value.min}
          onChange={(e) => onChange({ ...value, min: e.target.value })}
          className={inputClass}
        />
      </div>
      <span className="text-brand-muted text-sm" aria-hidden="true">—</span>
      <div className="relative flex-1 min-w-0 md:flex-none md:w-28">
        <span aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-brand-muted pointer-events-none">$</span>
        <input
          type="number"
          inputMode="numeric"
          min={0}
          placeholder="Hasta"
          aria-label="Precio hasta (UYU)"
          value={value.max}
          onChange={(e) => onChange({ ...value, max: e.target.value })}
          className={inputClass}
        />
      </div>
    </>
  )
}
