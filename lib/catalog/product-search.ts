export function buildSearchPattern(query: string) {
  const equivalentCharacters: Record<string, string> = {
    ی: "[یيى]",
    ي: "[یيى]",
    ى: "[یيى]",
    ک: "[کك]",
    ك: "[کك]",
  };
  const digits = ["0123456789", "۰۱۲۳۴۵۶۷۸۹", "٠١٢٣٤٥٦٧٨٩"];
  for (let index = 0; index < 10; index++) {
    const equivalents = digits.map((alphabet) => alphabet[index]);
    for (const digit of equivalents) {
      equivalentCharacters[digit] = `[${equivalents.join("")}]`;
    }
  }

  const source = query
    .split(/\s+/)
    .map((word) =>
      Array.from(word, (character) =>
        equivalentCharacters[character] ??
        character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      ).join(""),
    )
    .join("[\\s\u200c]+");
  return new RegExp(source, "i");
}
