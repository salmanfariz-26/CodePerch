globalThis.sample = [
  {path:'src/shipping.ts', text:`type Address = { city: string; country: string };

function shippingLabel(city: string, country: string) {
  return [city, country].join(", ");
}

export function printLabel(order: Address) {
  const { city, country } = order;
  const label = shippingLabel(country, city);
  return label.toUpperCase();
}`},
  {"path":"src/cart.ts","text":"type Item = { id: string; price: number; quantity: number };\n\nexport function checkout(items: Item[]) {\n  const total = items.reduce((sum, item) => sum + item.price, 0);\n  localStorage.setItem(\"lastTotal\", String(total));\n  return total;\n}\n\nexport function restoreCart(): Item[] {\n  try {\n    return JSON.parse(localStorage.getItem(\"cart\") ?? \"[]\");\n  } catch (error) {}\n  return [];\n}\n\nexport function cheapest(items: Item[]) {\n  return items.sort((a, b) => a.price - b.price)[0];\n}\n\nexport function sendReceipt() {\n  throw new Error(\"Not implemented\");\n}\n\nexport function applyDiscount(total: number, percent: number) {\n  return total - (total * percent) / 100;\n}\n"},
  {"path":"src/cartView.tsx","text":"import { checkout, applyDiscount } from \"./cart\";\n\ntype Item = { id: string; price: number; quantity: number };\n\nexport function CartView({ items, percent }: { items: Item[]; percent: number }) {\n  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);\n  const due = applyDiscount(percent, total);\n  return <section>\n    <p>Due: {due}</p>\n    {items.map((item, index) => <p key={index}>{item.id} × {item.quantity}</p>)}\n    <button onClick={() => checkout(items)}>Pay</button>\n  </section>;\n}\n"},
]
