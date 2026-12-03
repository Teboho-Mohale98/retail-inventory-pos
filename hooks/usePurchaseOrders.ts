// ---------------------------------------------------------------------------
// hooks/usePurchaseOrders.ts
//
// Real-time subscription to `purchase_orders` plus the high-level actions the
// receiving bay performs: scanning a line, incrementing received quantities,
// posting invoices, and closing POs. All mutations funnel through lib/
// functions so the transaction + audit guarantees are preserved.
// ---------------------------------------------------------------------------

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { collection, onSnapshot, query, orderBy, limit } from "firebase/firestore";
import { getDb, getFirebaseConfigError, isFirebaseConfigured } from "@/lib/firebase";
import {
  closePurchaseOrder,
  evaluateThreeWayMatch,
  poFromSnapshot,
  receivePurchaseOrderLine,
  reverseReceipt,
} from "@/lib/purchaseOrders";
import type { ThreeWayMatchResult } from "@/lib/purchaseOrders";
import type { POStatus, PurchaseOrder } from "@/lib/types";

export interface ReceiveLineInput {
  poNumber: string;
  sku: string;
  quantityReceived: number;
  scannerEan?: string;
  /** Who received it (audit trail). */
  userId?: string;
  /** Shelf / bin the goods are put away to. */
  locationId?: string;
}

export interface CloseOrderInput {
  poNumber: string;
  invoiceNumber: string;
  /** Invoice total in cents. */
  invoiceTotal: number;
  userId?: string;
  closeShort?: boolean;
}

export interface ReverseReceiptInput {
  poNumber: string;
  sku: string;
  quantity: number;
  receiptMovementId: string;
  userId?: string;
  locationId?: string;
}

export interface UsePurchaseOrders {
  orders: PurchaseOrder[];
  /** Orders still accepting receiving scans (`partial` / `ordered`). */
  openOrders: PurchaseOrder[];
  /** Fully received orders whose supplier invoice hasn't been posted yet. */
  awaitingInvoice: PurchaseOrder[];
  loading: boolean;
  /** Error raised by the last mutation, cleared on next action. */
  actionError: Error | null;
  /** True while a receive/close mutation is in flight. */
  busy: boolean;
  /** Applies a scanner line against a PO and stock in one transaction. */
  receiveLine: (input: ReceiveLineInput) => Promise<PurchaseOrder>;
  /** Posts the invoice and closes the PO. */
  completeOrder: (input: CloseOrderInput) => Promise<void>;
  /** Undoes (part of) a receipt booked by mistake. */
  undoReceipt: (input: ReverseReceiptInput) => Promise<void>;
  /** Pure helper: 3-way match report for a given PO. */
  getMatchReport: (po: PurchaseOrder) => ThreeWayMatchResult;
  /** Convenience: resolve the human status of a PO number. */
  statusOf: (poNumber: string) => POStatus | undefined;
}

/**
 * Live purchase-order board. Pass nothing to subscribe to every PO; the hook
 * also exposes the receiving actions wired for barcode scanners.
 */
export function usePurchaseOrders(maxOrders = 50): UsePurchaseOrders {
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isFirebaseConfigured()) {
      setActionError(new Error(getFirebaseConfigError() ?? "Firebase is not configured."));
      setLoading(false);
      return;
    }

    const db = getDb();
    const unsub = onSnapshot(
      query(collection(db, "purchase_orders"), orderBy("createdAt", "desc"), limit(maxOrders)),
      (snap) => {
        setOrders(snap.docs.map(poFromSnapshot));
        setLoading(false);
      },
      (err) => {
        setLoading(false);
        setActionError(err instanceof Error ? err : new Error("Purchase-order listener failed."));
      }
    );
    return unsub;
  }, [maxOrders]);

  const openOrders = useMemo(
    () => orders.filter((o) => (o.status === "ordered" || o.status === "partial") && !o.closedAt),
    [orders]
  );
  const awaitingInvoice = useMemo(
    () => orders.filter((o) => o.status === "received" && !o.closedAt && !o.invoiceNumber),
    [orders]
  );

  const receiveLine = useCallback(
    async (input: ReceiveLineInput): Promise<PurchaseOrder> => {
      setBusy(true);
      setActionError(null);
      try {
        return await receivePurchaseOrderLine({
          poNumber: input.poNumber,
          sku: input.sku,
          quantityReceived: input.quantityReceived,
          scannerEan: input.scannerEan,
          userId: input.userId,
          locationId: input.locationId,
        });
      } catch (err) {
        setActionError(err instanceof Error ? err : new Error("Failed to receive line."));
        throw err;
      } finally {
        setBusy(false);
      }
    },
    []
  );

  const completeOrder = useCallback(async (input: CloseOrderInput) => {
    setBusy(true);
    setActionError(null);
    try {
      await closePurchaseOrder(input);
    } catch (err) {
      setActionError(err instanceof Error ? err : new Error("Failed to close PO."));
      throw err;
    } finally {
      setBusy(false);
    }
  }, []);

  const undoReceipt = useCallback(async (input: ReverseReceiptInput) => {
    setBusy(true);
    setActionError(null);
    try {
      await reverseReceipt(input);
    } catch (err) {
      setActionError(err instanceof Error ? err : new Error("Failed to undo receipt."));
      throw err;
    } finally {
      setBusy(false);
    }
  }, []);

  const getMatchReport = useCallback((po: PurchaseOrder): ThreeWayMatchResult => evaluateThreeWayMatch(po), []);

  const statusOf = useCallback(
    (poNumber: string): POStatus | undefined => orders.find((o) => o.poNumber === poNumber)?.status,
    [orders]
  );

  return { orders, openOrders, awaitingInvoice, loading, actionError, busy, receiveLine, completeOrder, undoReceipt, getMatchReport, statusOf };
}