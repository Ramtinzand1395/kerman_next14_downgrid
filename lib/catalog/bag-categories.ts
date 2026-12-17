export const bagCategories = [
  { name: "کیف و کاور", slug: "bags-and-covers", parent: null },
  { name: "کیف PS5", slug: "ps5-bags", parent: "bags-and-covers" },
  { name: "کیف PS5 Fat", slug: "ps5-fat-bags", parent: "ps5-bags" },
  { name: "کیف PS5 Slim", slug: "ps5-slim-bags", parent: "ps5-bags" },
  { name: "کیف PS5 Pro", slug: "ps5-pro-bags", parent: "ps5-bags" },
  { name: "کاور دسته PS5", slug: "ps5-controller-covers", parent: "bags-and-covers" },
  { name: "کیف PS4", slug: "ps4-bags", parent: "bags-and-covers" },
  { name: "کاور دسته PS4", slug: "ps4-controller-covers", parent: "bags-and-covers" },
] as const;
