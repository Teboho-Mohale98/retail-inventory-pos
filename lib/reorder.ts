// ---------------------------------------------------------------------------
// lib/reorder.ts
//
// Turns live stock + recent sales into a reorder list that can be sent
// straight into a purchase order.
//
// A product needs reordering when on-hand stock is at or below the larger of
//   - its manual min-stock threshold, and
//   - its forecast reorder point (lead-time demand + safety stock).
//
// Suggested quantity is the larger of
//   - the forecast top-up to TARGET_STOCK_COVER_DAYS of demand, and
//   - a refill to twice the min threshold (for products with no sales yet),
// minus anything already on order in open purchase orders.
// ---------------------------------------------------------------------------

import { DEMAND_LOOKBACK_DAYS } from "./constants";
import { computeForecast } from "./forecasting";
import { collectDailyDemandBySku } from "./stockMovements";
import type { Product, PurchaseOrder, StockMovement } from "./types";

export interface ReorderSuggestion {
  product: Product;
  /** Units sold per day over the look-back window (0 when no sales yet). */
  dailyDemand: number;
  /** Stock level at which we should reorder. */
  reorderPoint: number;
  /** Units already ordered but not yet received, across open POs. */
  onOrder: number;
  /** Recommended units to order now (always >= 1). */
  suggestedQty: number;
  /** Days until stock runs out at the current sales rate, if known. */
  daysOfCover: number | null;
}

/** Units ordered but not yet received per SKU across open purchase orders. */
export function quantityOnOrder(orders: PurchaseOrder[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const po of orders) {
    if (po.status !== "ordered" && po.status !== "partial" && po.status !== "draft") continue;
    for (const item of po.items) {
      const outstanding = Math.max(0, item.quantityExpected - item.quantityReceived);
      if (outstanding > 0) out.set(item.sku, (out.get(item.sku) ?? 0) + outstanding);
    }
  }
  return out;
}

export function buildReorderSuggestions(
  products: Product[],
  movements: StockMovement[],
  openOrders: PurchaseOrder[] = []
): ReorderSuggestion[] {
  const demandBySku = collectDailyDemandBySku(movements);
  const onOrderBySku = quantityOnOrder(openOrders);
  const lookbackStart = Date.now() - DEMAND_LOOKBACK_DAYS * 86_400_000;

  const out: ReorderSuggestion[] = [];
  for (const product of products) {
    const forecast = computeForecast(product.sku, demandBySku.get(product.sku) ?? {}, {
      lookbackStart,
      currentStock: product.totalStock,
    });
    const trigger = Math.max(product.minStockThreshold, forecast.reorderPoint);
    const onOrder = onOrderBySku.get(product.sku) ?? 0;

    // Stock that is already on its way counts towards the trigger.
    if (product.totalStock + onOrder > trigger) continue;

    const refill = product.minStockThreshold * 2 - product.totalStock;
    const suggestedQty = Math.max(1, Math.max(forecast.suggestedOrderQty, refill) - onOrder);

    out.push({
      product,
      dailyDemand: forecast.dailyDemand,
      reorderPoint: trigger,
      onOrder,
      suggestedQty,
      daysOfCover: forecast.dailyDemand > 0 ? Math.floor(product.totalStock / forecast.dailyDemand) : null,
    });
  }

  // Most urgent first: out of stock, then fewest days of cover, then lowest stock.
  return out.sort((a, b) => {
    if ((a.product.totalStock <= 0) !== (b.product.totalStock <= 0)) return a.product.totalStock <= 0 ? -1 : 1;
    const da = a.daysOfCover ?? Number.POSITIVE_INFINITY;
    const db = b.daysOfCover ?? Number.POSITIVE_INFINITY;
    if (da !== db) return da - db;
    return a.product.totalStock - b.product.totalStock;
  });
}
