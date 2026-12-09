"use client";

type Props = {
  stock: number;
  onlineStock?: number;
  showOnline: boolean;
  available?: boolean;
  maxStock?: number;
  onChange: (stock: number, onlineStock: number) => void;
};

const fieldClass = "mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/15";

export default function InventoryFields({ stock, onlineStock, showOnline, available = true, maxStock, onChange }: Props) {
  const online = onlineStock ?? stock;
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs font-semibold text-slate-700">
          موجودی انبار
          <input required type="number" inputMode="numeric" min={0} max={maxStock} step={1} value={stock}
            className={fieldClass} onChange={event => {
              const next = Number(event.target.value);
              onChange(next, Math.min(online, next));
            }} />
        </label>
        {showOnline && (
          <label className="text-xs font-semibold text-slate-700">
            موجودی فروش آنلاین
            <input required type="number" inputMode="numeric" min={0} max={stock} step={1} value={online}
              className={fieldClass} onChange={event => onChange(stock, Number(event.target.value))} />
          </label>
        )}
      </div>
      {showOnline && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-slate-600">اختصاص‌نیافته: {Math.max(0, stock - online).toLocaleString("fa-IR")}</span>
          <span className={online > 0 && available ? "font-bold text-emerald-700" : "font-bold text-slate-600"}>
            {online > 0 && available ? "موجود در سایت" : "ناموجود در سایت"}
          </span>
          <button type="button" disabled={stock === online} onClick={() => onChange(stock, stock)}
            className="rounded-lg border border-teal-200 px-2 py-1.5 font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-50">
            اختصاص کل انبار به آنلاین
          </button>
        </div>
      )}
    </div>
  );
}
