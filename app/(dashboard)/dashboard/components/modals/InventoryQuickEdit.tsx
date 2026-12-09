"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { getOnlineStock, usesOnlineStock } from "@/lib/product-inventory";
import type { Product } from "@/types";
import InventoryFields from "./InventoryFields";

export default function InventoryQuickEdit({ product, onClose, onSave }: {
  product: Product;
  onClose: () => void;
  onSave: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [lines, setLines] = useState(() => product.productType === "multi"
    ? (product.variants ?? []).map(variant => ({
        variantId: variant._id, title: variant.title, stock: variant.stock,
        onlineStock: getOnlineStock(product, variant), active: variant.isActive !== false,
      }))
    : [{ variantId: undefined, title: product.title, stock: product.stock, onlineStock: getOnlineStock(product), active: true }]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const showOnline = usesOnlineStock(product);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !lines.length) return;
    setError("");
    setSaving(true);
    try {
      const response = await fetch(`/api/admin/product/${product._id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedInventoryVersion: product.inventoryVersion ?? 0,
          items: lines.map(({ variantId, stock, onlineStock }) => ({
            variantId, stock, ...(showOnline ? { onlineStock } : {}),
          })),
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || "ذخیرهٔ موجودی انجام نشد.");
      }
      onSave();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ذخیرهٔ موجودی انجام نشد.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} dir="rtl" aria-label="ویرایش سریع موجودی"
      onCancel={event => {
        event.preventDefault();
        if (!saving) onClose();
      }}
      className="w-[calc(100%-2rem)] max-w-lg rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-950/40">
      <form className="space-y-4" onSubmit={submit}>
        <div>
          <h2 className="text-base font-bold">ویرایش سریع موجودی</h2>
          <p className="mt-1 text-sm text-slate-600">{product.title}</p>
        </div>
        <div className="max-h-[55dvh] space-y-3 overflow-y-auto">
          {lines.map((line, index) => (
            <fieldset key={line.variantId ?? "single"} disabled={saving}>
              {line.variantId && <legend className="mb-1 text-sm font-semibold">{line.title}</legend>}
              <InventoryFields stock={line.stock} onlineStock={line.onlineStock} showOnline={showOnline}
                available={product.status === "published" && line.active}
                maxStock={product.condition === "used" ? 1 : undefined}
                onChange={(stock, onlineStock) => setLines(previous => previous.map((item, itemIndex) =>
                  itemIndex === index ? { ...item, stock, onlineStock } : item))} />
            </fieldset>
          ))}
        </div>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={saving || !lines.length} className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
            {saving ? "در حال ذخیره…" : "ذخیرهٔ موجودی"}
          </button>
          <button type="button" disabled={saving} onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-sm">بستن</button>
        </div>
      </form>
    </dialog>
  );
}
