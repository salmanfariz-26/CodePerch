import { checkout } from "./cart";

type Item = { id: string; price: number; quantity: number };

export function CartView({ items }: { items: Item[] }) {
  return <section>
    {items.map((item, index) => <p key={index}>{item.id} × {item.quantity}</p>)}
    <button onClick={() => checkout(items)}>Pay</button>
  </section>;
}
