// ---------------------------------------------------------------------------
// components/ReorderSuggestions.tsx
//
// "What should we order?" panel for admins. Lists products at or below their
// reorder level (threshold or forecast), nets off stock already on order,
// and hands the ticked lines to CreatePurchaseOrderDialog as a draft PO.
// ---------------------------------------------------------------------------

"use client";

import React, { useEffect, useMemo, useState } from "react";
import { CheckCircle2, ShoppingBasket } from "lucide-react";
import { useInventory } from "@/hooks/useInventory";
import { buildReorderSuggestions } from "@/lib/reorder";
import { formatMoney } from "@/lib/utils";
import type { PurchaseOrder } from "@/lib/types";
import type { DraftLine } from "@/components/CreatePurchaseOrderDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export interface ReorderSuggestionsProps {
  /** Live purchase orders, used to subtract quantities already on order. */
  orders: PurchaseOrder[];
  /** Called with the selected lines when the user creates a PO. */
  onCreatePO: (lines: DraftLine[]) => void;
}

export function ReorderSuggestions({ orders, onCreatePO }: ReorderSuggestionsProps) {
  const { productList, movements, loading } = useInventory(1000);
  const suggestions = useMemo(
    () => buildReorderSuggestions(productList, movements, orders),
    [productList, movements, orders]
  );

  // Per-SKU selection + editable quantity; new suggestions start selected.
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [qty, setQty] = useState<Record<string, string>>({});
  useEffect(() => {
    setSelected((prev) => {
      const next: Record<string, boolean> = {};
      for (const s of suggestions) next[s.product.sku] = prev[s.product.sku] ?? true;
      return next;
    });
  }, [suggestions]);

  const qtyFor = (sku: string, fallback: number) => {
    const n = Number(qty[sku]);
    return Number.isInteger(n) && n > 0 ? n : fallback;
  };

  const chosen = suggestions.filter((s) => selected[s.product.sku]);
  const total = chosen.reduce((a, s) => a + qtyFor(s.product.sku, s.suggestedQty) * s.product.costPrice, 0);
  const allChecked = suggestions.length > 0 && chosen.length === suggestions.length;

  const create = () =>
    onCreatePO(
      chosen.map((s) => ({
        sku: s.product.sku,
        quantity: qtyFor(s.product.sku, s.suggestedQty),
        unitPrice: s.product.costPrice,
      }))
    );

  if (loading) return null;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShoppingBasket className="h-4 w-4" /> Reorder suggestions
          </CardTitle>
          <CardDescription>
            Products at or below their reorder level, after counting stock already on order.
          </CardDescription>
        </div>
        {suggestions.length > 0 && (
          <Button onClick={create} disabled={chosen.length === 0}>
            Create PO for {chosen.length} item{chosen.length === 1 ? "" : "s"} · {formatMoney(total)}
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {suggestions.length === 0 ? (
          <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-success" /> Everything is above its reorder level. Nothing to order.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all suggestions"
                    checked={allChecked}
                    onChange={(e) =>
                      setSelected(Object.fromEntries(suggestions.map((s) => [s.product.sku, e.target.checked])))
                    }
                  />
                </TableHead>
                <TableHead>Product</TableHead>
                <TableHead className="text-right">On hand</TableHead>
                <TableHead className="text-right">Reorder at</TableHead>
                <TableHead className="text-right">On order</TableHead>
                <TableHead className="text-right">Sells / day</TableHead>
                <TableHead className="text-right">Order qty</TableHead>
                <TableHead className="text-right">Cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {suggestions.map((s) => {
                const sku = s.product.sku;
                const q = qtyFor(sku, s.suggestedQty);
                return (
                  <TableRow key={sku}>
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={`Include ${s.product.name}`}
                        checked={!!selected[sku]}
                        onChange={(e) => setSelected((prev) => ({ ...prev, [sku]: e.target.checked }))}
                      />
                    </TableCell>
                    <TableCell>
                      <p className="font-medium">{s.product.name}</p>
                      <p className="font-mono text-xs text-muted-foreground">{sku}</p>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {s.product.totalStock <= 0 ? <Badge variant="destructive">0</Badge> : s.product.totalStock}
                      {s.daysOfCover !== null && s.product.totalStock > 0 && (
                        <span className="block text-xs text-muted-foreground">~{s.daysOfCover}d left</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{s.reorderPoint}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.onOrder || "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.dailyDemand || "—"}</TableCell>
                    <TableCell className="text-right">
                      <Input
                        type="number"
                        min={1}
                        step={1}
                        aria-label={`Order quantity for ${s.product.name}`}
                        value={qty[sku] ?? String(s.suggestedQty)}
                        onChange={(e) => setQty((prev) => ({ ...prev, [sku]: e.target.value }))}
                        className="ml-auto h-8 w-20 text-right"
                      />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">
                      {formatMoney(q * s.product.costPrice)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
