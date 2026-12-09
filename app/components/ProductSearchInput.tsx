"use client";

import { useEffect, useId, useState, type ComponentPropsWithoutRef, type KeyboardEvent } from "react";

type Props = Omit<ComponentPropsWithoutRef<"input">, "type" | "list" | "onChange" | "value" | "defaultValue"> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  category?: string;
  suggestions?: readonly string[];
  wrapperClassName?: string;
};

export default function ProductSearchInput({
  value, defaultValue = "", onValueChange, category, suggestions, wrapperClassName, ...inputProps
}: Props) {
  const listId = useId();
  const [text, setText] = useState(defaultValue);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [response, setResponse] = useState<{ url: string; titles: string[] }>();
  const query = (value ?? text).trim();
  const hasLocalSuggestions = suggestions !== undefined;
  const parameters = new URLSearchParams({ q: query });
  if (category) parameters.set("category", category);
  const url = open && query.length >= 2 && !hasLocalSuggestions ? `/api/products/suggestions?${parameters}` : null;

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      try {
        const request = await fetch(url, { signal: controller.signal });
        if (!request.ok) return;
        const titles: string[] = await request.json();
        if (!controller.signal.aborted) setResponse({ url, titles });
      } catch {
        // The form still supports submitting the typed query.
      }
    }, 200);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [url]);

  const titles = open && query.length >= 2
    ? [...new Set(suggestions ?? (response?.url === url ? response.titles : []))]
        .filter(title => title !== query).slice(0, 6)
    : [];
  const selected = titles[active];

  function close() {
    setOpen(false);
    setActive(-1);
  }

  function change(next: string) {
    if (value === undefined) setText(next);
    onValueChange?.(next);
  }

  function choose(title: string) {
    change(title);
    close();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      close();
    } else if (event.key === "Enter" && selected) {
      event.preventDefault();
      choose(selected);
    } else if (event.key === "Enter") {
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!open) setOpen(true);
      if (!titles.length) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActive(index => index < 0 || index >= titles.length
        ? (delta > 0 ? 0 : titles.length - 1)
        : (index + delta + titles.length) % titles.length);
    }
  }

  return (
    <div className={`relative min-w-0 ${wrapperClassName ?? ""}`}>
      <input
        {...inputProps}
        type="search"
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-controls={titles.length ? listId : undefined}
        aria-expanded={titles.length > 0}
        aria-activedescendant={selected ? `${listId}-${active}` : undefined}
        value={value ?? text}
        onChange={event => {
          change(event.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={close}
        onKeyDown={onKeyDown}
      />
      {titles.length > 0 && (
        <ul id={listId} role="listbox" aria-label="نام‌های پیشنهادی محصول" className="absolute inset-x-0 top-full z-50 mt-1 max-h-64 overflow-auto rounded-xl border border-slate-200 bg-white p-1 text-start text-sm text-slate-900 shadow-xl">
          {titles.map((title, index) => (
            <li
              key={title}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              onPointerDown={event => event.preventDefault()}
              onClick={() => choose(title)}
              className={`cursor-pointer rounded-lg px-3 py-2.5 hover:bg-blue-50 ${index === active ? "bg-blue-50 text-blue-900" : ""}`}
            >
              {title}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
