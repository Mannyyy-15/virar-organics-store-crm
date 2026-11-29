import { createContext, useContext, useEffect, useState } from 'react';
import { apiFetch } from '../api';

const CartContext = createContext(null);
const CART_KEY = 'vo_cart';

function isValidItem(item) {
  return (
    item &&
    item.product &&
    Number.isInteger(item.product.id) &&
    item.product.id > 0 &&
    Number(item.product.price) >= 0 &&
    Number.isInteger(item.quantity) &&
    item.quantity > 0
  );
}

function readCart() {
  try {
    const saved = localStorage.getItem(CART_KEY);
    const parsed = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed.filter(isValidItem) : [];
  } catch {
    return [];
  }
}

export function CartProvider({ children }) {
  const [items, setItems] = useState(readCart);
  const productIds = [...new Set(items.map((item) => item.product.id))].sort().join(',');

  useEffect(() => {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(items));
    } catch {
      return;
    }
  }, [items]);

  useEffect(() => {
    if (!productIds) return undefined;
    let active = true;
    const ids = productIds.split(',').map(Number);

    Promise.all(
      ids.map((id) => apiFetch(`/products/${id}`).then((res) => res.product).catch(() => null))
    ).then((products) => {
      if (!active) return;
      setItems((prev) =>
        prev.flatMap((item) => {
          const fresh = products.find((product) => product && product.id === item.product.id);
          if (!fresh) return [item];
          if (!fresh.stock || fresh.stock <= 0) return [];
          return [{ ...item, product: fresh, quantity: Math.min(item.quantity, fresh.stock) }];
        })
      );
    });

    return () => {
      active = false;
    };
  }, [productIds]);

  function addItem(product, quantity = 1) {
    if (!product || !product.stock) return;
    setItems((prev) => {
      const requested = Math.max(1, Math.min(product.stock, quantity));
      const existing = prev.find((i) => i.product.id === product.id);
      if (existing) {
        const nextQty = Math.min(product.stock, existing.quantity + requested);
        return prev.map((i) => (i.product.id === product.id ? { ...i, product, quantity: nextQty } : i));
      }
      return [...prev, { product, quantity: requested }];
    });
  }

  function updateQuantity(productId, quantity) {
    if (quantity <= 0) {
      removeItem(productId);
      return;
    }
    setItems((prev) =>
      prev.flatMap((i) => {
        if (i.product.id !== productId) return [i];
        const max = Number(i.product.stock) || 0;
        if (max <= 0) return [];
        return [{ ...i, quantity: Math.min(max, quantity) }];
      })
    );
  }

  function removeItem(productId) {
    setItems((prev) => prev.filter((i) => i.product.id !== productId));
  }

  function clearCart() {
    setItems([]);
  }

  const totalCount = items.reduce((sum, i) => sum + i.quantity, 0);
  const totalAmount = items.reduce((sum, i) => sum + Number(i.product.price) * i.quantity, 0);

  return (
    <CartContext.Provider
      value={{ items, addItem, updateQuantity, removeItem, clearCart, totalCount, totalAmount }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  return useContext(CartContext);
}
