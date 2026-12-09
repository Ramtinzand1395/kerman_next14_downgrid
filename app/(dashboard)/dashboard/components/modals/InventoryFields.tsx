"use client";

type Props = {
  stock: number;
  storeStock?: number;
  showStore: boolean;
  available?: boolean;
  maxStock?: number;
  onChange: (stock: number, storeStock: number) => void;
};

const fieldClass = "mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/15";

export default function InventoryFields({ stock, storeStock, showStore, available = true, maxStock, onChange }: Props) {
  const store = storeStock ?? stock;
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs font-semibold text-slate-700">
          موجودی سایت
          <input required type="number" inputMode="numeric" min={0} max={maxStock} step={1} value={stock}
            className={fieldClass} onChange={event => onChange(Number(event.target.value), store)} />
        </label>
        {showStore && (
          <label className="text-xs font-semibold text-slate-700">
            موجودی فروشگاه
            <input required type="number" inputMode="numeric" min={0} max={maxStock} step={1} value={store}
              className={fieldClass} onChange={event => onChange(stock, Number(event.target.value))} />
          </label>
        )}
      </div>
      <p className={stock > 0 && available ? "text-xs font-bold text-emerald-700" : "text-xs font-bold text-slate-600"}>
        {stock > 0 && available ? "موجود در سایت" : "ناموجود در سایت"}
      </p>
    </div>
  );
}
