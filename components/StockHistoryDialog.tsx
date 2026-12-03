// ---------------------------------------------------------------------------
// components/StockHistoryDialog.tsx
//
// Per-product audit trail: every INBOUND / OUTBOUND / ADJUSTMENT movement for
// one SKU, newest first, with a running balance so a stock count can be
// traced back to the exact sale, delivery or correction that produced it.
// ---------------------------------------------------------------------------

"use client";

import React, { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { fetchSkuMovements, signedQuantity } from "@/lib/stockMovements";
import { MOVEMENT_TYPE_LABELS } from "@/lib/constants";
import { downloadCsv, formatDateTime, toCsv } from "@/lib/utils";
import type { Product, StockMovement } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const HISTORY_LIMIT = 200;

export interface StockHistoryDialogProps {
  product: Product | null;
  onOpenChange: (open: boolean) => void;
  /** Show the CSV export button. */
  canExport?: boolean;
}

export function StockHistoryDialog({ product, onOpenChange, canExport = false }: StockHistoryDialogProps) {
  const [rows, setRows] = useState<StockMovement[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sku = product?.sku;

  useEffect(() => {
    if (!sku) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRows([]);
    fetchSkuMovements(sku, HISTORY_LIMIT)
      .then((list) => !cancelled && setRows(list))
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : "Could not load history.";
        setError(
          msg.includes("index")
            ? "This view needs a new Firestore index. Run `firebase deploy --only firestore:indexes`, wait a few minutes, then try again."
            : msg
        );
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [sku]);

  // Running balance, walking back from today's stock (rows are newest first).
  let balance = product?.totalStock ?? 0;
  const withBalance = rows.map((m) => {
    const after = balance;
    balance -= signedQuantity(m);
    return { m, after };
  });

  const exportCsv = () => {
    if (!product) return;
    const csv = toCsv(
      ["Date", "Type", "Change", "Balance after", "Reference", "Reason", "Location", "User"],
      withBalance.map(({ m, after }) => [
        formatDateTime(m.timestamp), MOVEMENT_TYPE_LABELS[m.type]?.label ?? m.type, signedQuantity(m), after,
        m.referenceId ?? "", m.reason ?? "", m.locationId ?? "", m.userId ?? "",
      ])
    );
    downloadCsv(`stock-history-${product.sku}.csv`, csv);
  };

  return (
    <Dialog open={!!product} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Stock history · {product?.name}</DialogTitle>
          <DialogDescription>
            <span className="font-mono">{product?.sku}</span> · {product?.totalStock ?? 0} on hand now ·{" "}
            {rows.length >= HISTORY_LIMIT ? `latest ${HISTORY_LIMIT} movements` : `${rows.length} movements`}
          </DialogDescription>
        </DialogHeader>

        {error && (
          <Alert variant="destructive">
            <AlertTitle>History unavailable</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {loading ? (
          <div className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : !error && rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No stock movements recorded for this product yet.</p>
        ) : (
          !error && (
            <>
              {canExport && (
                <div className="flex justify-end">
                  <Button variant="outline" size="sm" onClick={exportCsv}>
                    <Download className="h-4 w-4" /> Export CSV
                  </Button>
                </div>
              )}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Change</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                    <TableHead>Reference / reason</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {withBalance.map(({ m, after }) => {
                    const qty = signedQuantity(m);
                    const meta = MOVEMENT_TYPE_LABELS[m.type];
                    return (
                      <TableRow key={m.id}>
                        <TableCell className="whitespace-nowrap text-xs">{formatDateTime(m.timestamp)}</TableCell>
                        <TableCell>
                          <Badge variant={meta?.tone ?? "secondary"}>{meta?.label ?? m.type}</Badge>
                        </TableCell>
                        <TableCell className={`text-right font-semibold tabular-nums ${qty < 0 ? "text-destructive" : "text-success"}`}>
                          {qty > 0 ? `+${qty}` : qty}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{after}</TableCell>
                        <TableCell className="max-w-[260px] truncate text-xs text-muted-foreground">
                          {[m.referenceId, m.reason].filter(Boolean).join(" · ") || "—"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </>
          )
        )}
      </DialogContent>
    </Dialog>
  );
}
