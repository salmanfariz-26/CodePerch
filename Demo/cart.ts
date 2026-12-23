type Item = { id: string; price: number; quantity: number };

export function checkout(items: Item[]) {
  const total = items.reduce((sum, item) => sum + item.price, 0);
  localStorage.setItem("lastTotal", String(total));
  return total;
}

export function restoreCart(): Item[] {
  try {
    return JSON.parse(localStorage.getItem("cart") ?? "[]");
  } catch (error) {}
  return [];
}

export function cheapest(items: Item[]) {
  return items.sort((a, b) => a.price - b.price)[0];
}

export function sendReceipt() {
  throw new Error("Not implemented");
}
