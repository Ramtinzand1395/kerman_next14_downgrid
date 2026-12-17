"use client";

import Image from "next/image";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CampaignImage } from "@/validations/storefront-campaign";
import { formatTehran, parseTehran } from "@/lib/campaigns/tehran";

export const inputClass = "min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-teal-700";
export const buttonClass = "inline-flex min-h-10 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50";
export const primaryClass = "inline-flex min-h-10 items-center justify-center rounded-lg bg-teal-700 px-4 py-2 text-sm font-bold text-white hover:bg-teal-800 disabled:opacity-50";

function Label({ text, children }: { text: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1 text-sm font-semibold text-slate-700"><span>{text}</span>{children}</label>;
}

export function Text({ label, value, set, type = "text", required, area = false }: {
  label: string; value: string; set: (value: string) => void; type?: string; required?: boolean; area?: boolean;
}) {
  return <Label text={label}>{area
    ? <textarea className={inputClass} value={value} onChange={(e) => set(e.target.value)} rows={3} required={required} />
    : <input className={inputClass} type={type} value={value} onChange={(e) => set(e.target.value)} required={required} />}
  </Label>;
}

export function ColorField({ label, value, fallback, set }: {
  label: string; value?: string; fallback: string; set: (value: string | undefined) => void;
}) {
  return <div className="flex items-end gap-2">
    <input type="color" aria-label={label + "، انتخاب رنگ"} className="h-10 w-12 shrink-0 cursor-pointer"
      value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback}
      onChange={(event) => set(event.target.value)} />
    <Label text={label}>
      <input className={inputClass} dir="ltr" value={value ?? ""} placeholder={fallback}
        pattern="#[0-9a-fA-F]{6}" maxLength={7} title="کد HEX شش‌رقمی مانند #FFFFFF"
        onChange={(event) => set(event.target.value || undefined)} />
    </Label>
  </div>;
}

export function NumberField({ label, value, set, min = 0, max = 1000 }: {
  label: string; value: number; set: (value: number) => void; min?: number; max?: number;
}) {
  return <Label text={label}><input className={inputClass} type="number" value={value}
    onChange={(e) => set(Number(e.target.value))} min={min} max={max} required /></Label>;
}

export function Check({ label, value, set }: { label: string; value: boolean; set: (value: boolean) => void }) {
  return <label className="inline-flex min-h-9 items-center gap-2 text-sm font-semibold text-slate-700">
    <input type="checkbox" className="size-4 accent-teal-700" checked={value} onChange={(e) => set(e.target.checked)} />{label}
  </label>;
}

export function Select<T extends string>({ label, value, options, set }: {
  label: string; value: T; options: ReadonlyArray<readonly [T, string]>; set: (value: T) => void;
}) {
  return <Label text={label}><select className={inputClass} value={value} onChange={(e) => set(e.target.value as T)}>
    {options.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
  </select></Label>;
}

export function DateField({ label, value, set }: { label: string; value: string | null; set: (value: string | null) => void }) {
  const [text, setText] = useState(() => formatTehran(value));
  const [error, setError] = useState("");
  return <Label text={label}><input className={inputClass} dir="ltr" value={text} placeholder="1405/09/30 20:30"
    onChange={({ currentTarget: target }) => {
      setText(target.value);
      try {
        set(parseTehran(target.value));
        target.setCustomValidity(""); setError("");
      } catch (issue) {
        const message = (issue as Error).message;
        target.setCustomValidity(message); setError(message);
      }
    }} />{error && <span className="text-xs text-red-700">{error}</span>}</Label>;
}

export function Panel({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return <details className="overflow-hidden rounded-xl border border-slate-200 bg-white" open={open || undefined}>
    <summary className="cursor-pointer px-4 py-4 font-black text-slate-900">{title}</summary>
    <div className="grid gap-4 border-t border-slate-100 p-4">{children}</div>
  </details>;
}

export type Asset = CampaignImage & { device: "mobile" | "desktop" };

export function Photo({ label, value, set, id, device = "desktop", assets, onUpload, dimensions }: {
  label: string; value: CampaignImage | null; set: (asset: CampaignImage | null) => void;
  id?: string; device?: "mobile" | "desktop"; assets: Asset[]; onUpload: (asset: Asset) => void; dimensions?: string;
}) {
  const [progress, setProgress] = useState<number | null>(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const request = useRef<XMLHttpRequest | null>(null);
  const assign = useRef(set);
  useEffect(() => { assign.current = set; }, [set]);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  function upload(file?: File) {
    if (!file || !id || request.current) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024 || !file.size) {
      setError("تصویر JPG، PNG یا WebP تا ۸ مگابایت انتخاب کنید.");
      return;
    }
    setError("");
    setPreview(URL.createObjectURL(file));
    const xhr = new XMLHttpRequest();
    request.current = xhr;
    xhr.open("POST", "/api/admin/campaigns/" + id + "/assets");
    xhr.responseType = "json";
    xhr.timeout = 45_000;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) setProgress(Math.round(event.loaded / event.total * 100));
    };
    xhr.onload = () => {
      if (xhr.status === 201 && xhr.response?.data) {
        const asset = xhr.response.data as CampaignImage;
        assign.current(asset); onUpload({ ...asset, device });
      } else setError(xhr.response?.error || "آپلود تصویر کامل نشد.");
    };
    xhr.onerror = xhr.ontimeout = () => setError("ارتباط با سرویس تصویر قطع شد.");
    xhr.onloadend = () => { request.current = null; setProgress(null); setPreview(""); };
    setProgress(0);
    const form = new FormData();
    form.set("file", file);
    form.set("device", device);
    xhr.send(form);
  }
  return <div onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); upload(event.dataTransfer.files[0]); }}
    className="grid content-start gap-2 rounded-xl border border-dashed border-slate-300 p-3 text-sm">
    <strong>{label}</strong>
    {dimensions && <p className="text-xs text-slate-600">ابعاد پیشنهادی {dimensions}</p>}
    {(preview || value) && <Image src={preview || value!.url} unoptimized={Boolean(preview)}
      alt={label} width={preview ? 480 : value!.width} height={preview ? 270 : value!.height} sizes="480px"
      className="max-h-44 w-full rounded-lg bg-slate-50 object-contain" />}
    <label className={buttonClass + " cursor-pointer"}>
      {value ? "تغییر تصویر" : "انتخاب فایل یا کشیدن تصویر"}
      <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" disabled={!id || progress !== null}
        onChange={(event) => { upload(event.target.files?.[0]); event.target.value = ""; }} />
    </label>
    {!id && <p className="text-xs text-slate-500">برای آپلود ابتدا پیش‌نویس را ذخیره کنید.</p>}
    {assets.length > 0 && <select aria-label={"تصاویر قبلی " + label} className={inputClass} value=""
      onChange={(event) => { const asset = assets.find((item) => item.publicId === event.target.value); if (asset) set(asset); }}>
      <option value="">انتخاب از تصاویر کمپین‌ها</option>
      {assets.filter((item) => item.device === device).map((item) =>
        <option key={item.publicId} value={item.publicId}>{item.publicId.split("/").at(-1)} ({item.width} × {item.height})</option>)}
    </select>}
    {value && <button type="button" className={buttonClass} onClick={() => set(null)}>قطع ارتباط تصویر</button>}
    {progress !== null && <div role="status"><progress value={progress} max="100" className="w-full" />{progress === 100 ? "پردازش تصویر" : progress.toLocaleString("fa-IR") + "٪"}</div>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </div>;
}
