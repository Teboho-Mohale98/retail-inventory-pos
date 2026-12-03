"use client";

// ---------------------------------------------------------------------------
// app/(app)/inventory/page.tsx
//
// Article Master Data. Admin can create / edit / delete articles and correct
// stock; every role sees the live table with stock health and can open a
// product's movement history. Stock corrections (loss, damage, shrinkage,
// found stock) are written through the movement audit trail.
// ---------------------------------------------------------------------------

import React, { useState } from "react";
import { Minus, Plus, Settings2 } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useInventory } from "@/hooks/useInventory";
import { useStockMovements } from "@/hooks/useStockMovements";
import { InventoryTable } from "@/components/InventoryTable";
import { ProductFormDialog } from "@/components/ProductFormDialog";
import { StockHistoryDialog } from "@/components/StockHistoryDialog";
import { deleteProduct } from "@/lib/products";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { PRODUCT_CATEGORIES } from "@/lib/constants";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Product, StockDirection } from "@/lib/types";

/** Reasons offered per direction, so "damage" can never ADD stock. */
const ADJUST_REASONS: Record<StockDirection, string[]> = {
  out: ["shrinkage", "damage", "loss", "expired", "cycle count correction"],
  in: ["found stock", "customer return", "cycle count correction"],
};

export default function InventoryPage() {
  const inventory = useInventory(2000);
  const { profile, user, can } = useAuth();
  const { adjust, busy: adjustBusy } = useStockMovements(5);

  const [category, setCategory] = useState("all");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [historyFor, setHistoryFor] = useState<Product | null>(null);

  // Delete confirmation
  const [deleting, setDeleting] = useState<Product | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Adjust-stock form state
  const [adjustSku, setAdjustSku] = useState("");
  const [direction, setDirection] = useState<StockDirection>("out");
  const [qtyInput, setQtyInput] = useState("");
  const [reason, setReason] = useState(ADJUST_REASONS.out[0]);
  const [adjustMsg, setAdjustMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const canManage = can("manage_products");
  const canAdjust = can("adjust_stock");
  const canExport = can("export_data");
  const adjustProduct = adjustSku ? inventory.products.get(adjustSku) : undefined;
  const qty = Number(qtyInput);
  const qtyValid = Number.isInteger(qty) && qty > 0;
  const resulting = adjustProduct ? adjustProduct.totalStock + (direction === "out" ? -qty : qty) : null;
  const wouldGoNegative = qtyValid && resulting !== null && resulting < 0;

  const changeDirection = (d: StockDirection) => {
    setDirection(d);
    setReason(ADJUST_REASONS[d][0]);
  };

  const runAdjustment = async () => {
    if (!adjustProduct || !qtyValid || wouldGoNegative) return;
    setAdjustMsg(null);
    try {
      await adjust({
        sku: adjustProduct.sku,
        quantity: qty,
        direction,
        reason,
        userId: user?.uid,
        locationId: profile?.defaultLocationId,
      });
      setAdjustMsg({
        tone: "success",
        text: `${direction === "out" ? "Removed" : "Added"} ${qty} × ${adjustProduct.name} (${reason}). Stock is now ${resulting}.`,
      });
      setQtyInput("");
    } catch (err) {
      setAdjustMsg({ tone: "error", text: err instanceof Error ? err.message : "Adjustment failed." });
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await deleteProduct(deleting.sku);
      setDeleting(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Article master data</h1>
          <p className="text-sm text-muted-foreground">
            Products, prices, barcodes and real-time stock across all locations.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger className="w-44">
              <SelectValue placeholder="Category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              {PRODUCT_CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {canManage && (
            <Button onClick={() => { setEditing(null); setFormOpen(true); }}>
              <Plus className="h-4 w-4" /> New product
            </Button>
          )}
        </div>
      </div>

      <InventoryTable
        inventory={inventory}
        category={category}
        showLocations={canManage || canAdjust}
        canExport={canExport}
        onHistory={setHistoryFor}
        onEdit={canManage ? (p) => { setEditing(p); setFormOpen(true); } : undefined}
        onDelete={canManage ? (p) => { setDeleteError(null); setDeleting(p); } : undefined}
      />

      {canAdjust && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Adjust stock</CardTitle>
            <CardDescription>
              Correct counts for losses, damage, returns or a stock-take. Every change is logged in the product&apos;s history.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-64">
                <Label className="mb-1 block text-xs text-muted-foreground">Product</Label>
                <Select value={adjustSku} onValueChange={(sku) => { setAdjustSku(sku); setAdjustMsg(null); }}>
                  <SelectTrigger>
                    <SelectValue placeholder="Pick a product…" />
                  </SelectTrigger>
                  <SelectContent>
                    {[...inventory.productList]
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map((p) => (
                        <SelectItem key={p.sku} value={p.sku}>
                          {p.name} · {p.sku} ({p.totalStock})
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="mb-1 block text-xs text-muted-foreground">Direction</Label>
                <div className="flex rounded-md border p-0.5" role="group" aria-label="Adjustment direction">
                  <Button
                    type="button"
                    size="sm"
                    variant={direction === "out" ? "destructive" : "ghost"}
                    onClick={() => changeDirection("out")}
                    aria-pressed={direction === "out"}
                  >
                    <Minus className="h-3.5 w-3.5" /> Remove
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={direction === "in" ? "success" : "ghost"}
                    onClick={() => changeDirection("in")}
                    aria-pressed={direction === "in"}
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </Button>
                </div>
              </div>

              <div>
                <Label htmlFor="adjust-qty" className="mb-1 block text-xs text-muted-foreground">Quantity</Label>
                <Input
                  id="adjust-qty"
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={qtyInput}
                  onChange={(e) => setQtyInput(e.target.value)}
                  className="w-28"
                  disabled={!adjustProduct}
                  placeholder="0"
                />
              </div>

              <div>
                <Label className="mb-1 block text-xs text-muted-foreground">Reason</Label>
                <Select value={reason} onValueChange={setReason}>
                  <SelectTrigger className="w-48">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ADJUST_REASONS[direction].map((r) => (
                      <SelectItem key={r} value={r}>
                        {r}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Button
                variant="outline"
                onClick={() => void runAdjustment()}
                disabled={!adjustProduct || !qtyValid || wouldGoNegative || adjustBusy}
              >
                <Settings2 className="h-4 w-4" /> {adjustBusy ? "Saving…" : "Apply adjustment"}
              </Button>
            </div>

            <div className="mt-3 space-y-1 text-xs">
              {adjustProduct && qtyValid && !wouldGoNegative && (
                <p className="text-muted-foreground">
                  {adjustProduct.totalStock} on hand → <span className="font-semibold text-foreground">{resulting}</span> after this adjustment.
                </p>
              )}
              {wouldGoNegative && adjustProduct && (
                <p className="text-destructive">
                  Only {adjustProduct.totalStock} on hand — you can remove at most {adjustProduct.totalStock}.
                </p>
              )}
              {adjustMsg && (
                <p className={adjustMsg.tone === "error" ? "text-destructive" : "text-success"}>{adjustMsg.text}</p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <ProductFormDialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) setEditing(null);
        }}
        editing={editing}
        onSaved={() => setEditing(null)}
      />

      <StockHistoryDialog
        product={historyFor ? inventory.products.get(historyFor.sku) ?? historyFor : null}
        onOpenChange={(open) => !open && setHistoryFor(null)}
        canExport={canExport}
      />

      <Dialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {deleting?.name}?</DialogTitle>
            <DialogDescription>
              This removes <span className="font-mono">{deleting?.sku}</span> from the article master. Its stock
              movement history is kept for auditing. This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>
          {deleting && deleting.totalStock > 0 && !deleteError && (
            <Alert>
              <AlertTitle>Stock still on hand</AlertTitle>
              <AlertDescription>
                {deleting.totalStock} unit(s) are in stock. Remove them with &quot;Adjust stock&quot; first (e.g. reason
                &quot;damage&quot; or &quot;loss&quot;), then delete.
              </AlertDescription>
            </Alert>
          )}
          {deleteError && (
            <Alert variant="destructive">
              <AlertTitle>Could not delete</AlertTitle>
              <AlertDescription>{deleteError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void confirmDelete()}
              disabled={deleteBusy || (deleting?.totalStock ?? 0) > 0}
            >
              {deleteBusy ? "Deleting…" : "Delete product"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
