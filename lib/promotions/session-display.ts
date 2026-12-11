const keyPrefix = "kermanatari:promotion:seen:";

export function createPromotionDisplayTracker(getStorage: () => Pick<Storage, "getItem" | "setItem">) {
  const seen = new Set<string>();
  return (id: string) => {
    if (seen.has(id)) return false;
    seen.add(id);
    try {
      const storage = getStorage();
      const key = keyPrefix + id;
      if (storage.getItem(key)) return false;
      storage.setItem(key, "1");
    } catch {
      // Fall back to the in-memory set while the document remains open.
    }
    return true;
  };
}
