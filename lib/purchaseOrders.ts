// ---------------------------------------------------------------------------
// lib/purchaseOrders.ts
//
// Purchase-order lifecycle with **3-Way Matching** — the AP check that
// reconciles three documents per line:
//   1. Purchase Order  (what we ordered:  quantityExpected)
//   2. Goods Received  (physical count:   quantityReceived)
//   3. Supplier Invoice (invoiceNumber + unit price tolerance)
//
// `receivePurchaseOrderLine()` is the receiving-bay entry point. It
// atomically updates the PO, the product stock ledger, and the movement
// audit trail inside a single Firestore transaction — so a received carton
// can never update "goods received" without also updating stock.
// ---------------------------------------------------------------------------

import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  orderBy,
  limit,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
  type DocumentData,
  type QueryDocumentSnapshot,
} from "firebase/firestore";
import { getDb } from "./firebase";
import { THREE_WAY_MATCH_TOLERANCE_PERCENT } from "./constants";
import type { POStatus, PurchaseOrder, PurchaseOrderItem, StockMovement } from "./types";
import { applyMovementInTransaction, movementFromSnapshot } from "./stockMovements";
import { pad } from "./utils";

/** Result of running 3-way matching over every line of a PO. */
export interface ThreeWayMatchResult {
  status: "matched" | "mismatch" | "pending";
  /** Per-line breakdown of the reconciliation. */
  lines: Array<{
    sku: string;
    expected: number;
    received: number;
    difference: number;
    /** True when received is inside the configured tolerance envelope. */
    matched: boolean;
  }>;
  note?: string;
  /** Value of goods received at PO prices (cents). */
  receivedValue: number;
  /** Supplier invoice total (cents), when posted. */
  invoiceTotal?: number;
  /** True when the invoice total is within tolerance of the received value. */
  amountMatched?: boolean;
}

/**
 * Creates a purchase order with a human-readable, zero-padded number like
 * `PO-2026-0001`. The sequence counter lives in `counters/po` and is
 * incremented atomically to prevent duplicate numbers under concurrency.
 */
export async function createPurchaseOrder(input: {
  vendor: string;
  items: Array<Pick<PurchaseOrderItem, "sku" | "name" | "quantityExpected" | "unitPrice" | "ean">>;
  expectedDelivery?: string;
  note?: string;
  createdBy?: string;
}): Promise<PurchaseOrder> {
  const db = getDb();

  if (input.vendor.trim().length === 0) throw new Error("Vendor name is required.");
  if (input.items.length === 0) throw new Error("A purchase order must contain at least one line item.");
  const badQty = input.items.find((it) => it.quantityExpected <= 0);
  if (badQty) throw new Error(`Line item "${badQty.sku}" has an invalid expected quantity.`);

  const poNumber = await withSequence("po", (seq) => `PO-${new Date().getFullYear()}-${pad(seq, 4)}`);

  const ref = doc(db, "purchase_orders", poNumber);
  await setDoc(ref, {
    poNumber,
    vendor: input.vendor,
    status: "ordered",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    expectedDelivery: input.expectedDelivery ?? "",
    note: input.note ?? "",
    createdBy: input.createdBy ?? "",
    invoiceNumber: "",
    items: input.items.map((it) => ({
      ...it,
      quantityReceived: 0,
      name: it.name || it.sku,
    })),
  });

  const snap = await getDoc(ref);
  return poFromData(poNumber, snap.data() as DocumentData);
}

/** Maps a purchase-order document into the typed model. */
export function poFromData(id: string, data: DocumentData): PurchaseOrder {
  const createdAt = data.createdAt?.toDate?.();
  const updatedAt = data.updatedAt?.toDate?.();
  return {
    poNumber: id,
    vendor: data.vendor ?? "",
    status: (data.status as POStatus) ?? "ordered",
    invoiceNumber: data.invoiceNumber ?? "",
    expectedDelivery: data.expectedDelivery ?? "",
    note: data.note ?? "",
    createdBy: data.createdBy ?? "",
    invoiceTotal: typeof data.invoiceTotal === "number" ? data.invoiceTotal : undefined,
    closedAt: data.closedAt?.toDate?.()?.toISOString?.() ?? (data.closedAt || undefined),
    closedBy: data.closedBy || undefined,
    closedShort: data.closedShort === true,
    items: Array.isArray(data.items) ? (data.items as PurchaseOrderItem[]) : [],
    createdAt: createdAt ? createdAt.toISOString() : (data.createdAt as string) ?? "",
    updatedAt: updatedAt ? updatedAt.toISOString() : (data.updatedAt as string) ?? "",
  } as PurchaseOrder;
}

/** Snapshot adapter for purchase orders. */
export function poFromSnapshot(snap: QueryDocumentSnapshot): PurchaseOrder {
  // "estimate": a just-written serverTimestamp reads as local time instead of null.
  return poFromData(snap.id, snap.data({ serverTimestamps: "estimate" }));
}

/** Fetches the most recent PO documents, newest first. */
export async function listPurchaseOrders(max = 100): Promise<PurchaseOrder[]> {
  const db = getDb();
  const snap = await getDocs(query(collection(db, "purchase_orders"), orderBy("createdAt", "desc"), limit(max)));
  return snap.docs.map(poFromSnapshot);
}

/** Fetches a single purchase order by number. */
export async function getPurchaseOrder(poNumber: string): Promise<PurchaseOrder | null> {
  const db = getDb();
  const snap = await getDoc(doc(db, "purchase_orders", poNumber));
  return snap.exists() ? poFromSnapshot(snap) : null;
}

/**
 * Derives the overall PO status from its line items:
 * - every line fully received -> `received`
 * - some lines received        -> `partial`
 * - nothing received yet       -> `ordered`
 */
export function computePOStatus(items: PurchaseOrderItem[]): POStatus {
  if (items.length === 0) return "ordered";
  const allReceived = items.every((it) => it.quantityReceived >= it.quantityExpected);
  const anyProgress = items.some((it) => it.quantityReceived > 0);
  if (allReceived) return "received";
  if (anyProgress) return "partial";
  return "ordered";
}

/**
 * Adds a received quantity for one PO line and instantly reflects it in the
 * product stock + movement audit trail — all inside a single transaction.
 *
 * The `sku` OR the scanner-captured `ean` must match a line on the PO.
 *
 * @throws when over-receiving, the PO is cancelled, or the line is unknown.
 */
export async function receivePurchaseOrderLine(
  input: {
    poNumber: string;
    sku: string;
    quantityReceived: number;
    userId?: string;
    locationId?: string;
    /** When provided, 3-way match is evaluated against the invoice. */
    invoiceNumber?: string;
    scannerEan?: string;
  }
): Promise<PurchaseOrder> {
  const qty = Math.max(0, Math.round(input.quantityReceived));
  if (qty <= 0) throw new Error("Received quantity must be greater than zero.");

  const db = getDb();
  const poRef = doc(db, "purchase_orders", input.poNumber);
  const movementRef = doc(collection(db, "stock_movements"));

  await runTransaction(db, async (tx) => {
    const poSnap = await tx.get(poRef);
    if (!poSnap.exists()) throw new Error(`Purchase order "${input.poNumber}" does not exist.`);

    const po = poFromData(input.poNumber, poSnap.data() as DocumentData);
    if (po.status === "cancelled") throw new Error("Cannot receive goods on a cancelled purchase order.");
    if (po.closedAt) throw new Error(`${input.poNumber} is already closed — its invoice has been posted.`);

    const itemIndex = po.items.findIndex(
      (it) => it.sku === input.sku || (input.scannerEan && it.ean === input.scannerEan)
    );
    if (itemIndex === -1) {
      throw new Error(`SKU "${input.sku}" is not on purchase order "${input.poNumber}".`);
    }

    const item = po.items[itemIndex];
    const newReceived = item.quantityReceived + qty;
    if (newReceived > item.quantityExpected) {
      throw new Error(
        `Over-receipt blocked: "${item.name ?? item.sku}" expected ${item.quantityExpected}, ` +
          `already received ${item.quantityReceived}, scanning ${qty} more would exceed the order.`
      );
    }

    const items = po.items.map((it) =>
      it.sku === item.sku ? { ...it, quantityReceived: newReceived } : it
    );
    const status = computePOStatus(items);

    // Stock ledger + audit trail, in the SAME transaction as the PO update.
    // This must run BEFORE the PO write: it reads the product document, and
    // Firestore transactions reject any read issued after a write.
    await applyMovementInTransaction(tx, movementRef, {
      type: "INBOUND",
      sku: item.sku,
      quantity: qty,
      referenceId: input.poNumber,
      userId: input.userId,
      locationId: input.locationId,
      ean: input.scannerEan,
      reason: `Received against ${input.poNumber}`,
    });

    tx.update(poRef, {
      items,
      status,
      updatedAt: serverTimestamp(),
      invoiceNumber: input.invoiceNumber ?? po.invoiceNumber ?? "",
    });
  });

  return (await getPurchaseOrder(input.poNumber))!;
}

/** Value of the goods received so far, at PO unit prices (cents). */
export function receivedValue(po: PurchaseOrder): number {
  return po.items.reduce((a, it) => a + it.quantityReceived * it.unitPrice, 0);
}

/**
 * 3-Way Matching for a PO. Compares, within THREE_WAY_MATCH_TOLERANCE_PERCENT:
 *   1. ordered vs received quantity, per line
 *   2. the supplier invoice total vs the value of goods received
 * `pending` until every line is received (or the PO was closed short) AND
 * an invoice is posted. Pure function — safe for SSR and unit tests.
 */
export function evaluateThreeWayMatch(po: PurchaseOrder): ThreeWayMatchResult {
  const lines = po.items.map((it) => {
    const difference = it.quantityReceived - it.quantityExpected;
    const tolerance = Math.round((it.quantityExpected * THREE_WAY_MATCH_TOLERANCE_PERCENT) / 100);
    const matched = difference >= -tolerance && difference <= tolerance;
    return { sku: it.sku, expected: it.quantityExpected, received: it.quantityReceived, difference, matched };
  });

  const value = receivedValue(po);
  const invoiceTotal = po.invoiceTotal;
  const amountMatched =
    invoiceTotal === undefined
      ? undefined
      : Math.abs(invoiceTotal - value) <= Math.round((value * THREE_WAY_MATCH_TOLERANCE_PERCENT) / 100);

  const allWithinTolerance = lines.every((l) => l.matched);
  const fullyReceived = po.items.every((it) => it.quantityReceived >= it.quantityExpected);
  const base = { lines, receivedValue: value, invoiceTotal, amountMatched };

  if (!fullyReceived && !po.closedAt) {
    return { ...base, status: "pending", note: "Waiting for the rest of the delivery." };
  }
  if (!po.invoiceNumber) {
    return { ...base, status: "pending", note: "Waiting for the supplier invoice." };
  }
  if (!allWithinTolerance) {
    return { ...base, status: "mismatch", note: "Received quantities differ from the order by more than the tolerance." };
  }
  if (amountMatched === false) {
    return { ...base, status: "mismatch", note: "The invoice total doesn't match the value of goods received." };
  }
  return { ...base, status: "matched" };
}

/**
 * Posts the supplier invoice and closes the PO. Refuses to close an order
 * that is still missing goods unless `closeShort` is set (the supplier won't
 * send the rest), so a half-delivered order is never closed by accident.
 */
export async function closePurchaseOrder(input: {
  poNumber: string;
  invoiceNumber: string;
  /** Invoice total in cents. */
  invoiceTotal: number;
  userId?: string;
  closeShort?: boolean;
}): Promise<void> {
  const invoiceNumber = input.invoiceNumber.trim();
  if (!invoiceNumber) throw new Error("Enter the supplier's invoice number.");
  if (!Number.isFinite(input.invoiceTotal) || input.invoiceTotal < 0) throw new Error("Enter the invoice total, e.g. 1250.00.");

  const db = getDb();
  const ref = doc(db, "purchase_orders", input.poNumber);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`Purchase order "${input.poNumber}" does not exist.`);
    const po = poFromData(input.poNumber, snap.data());
    if (po.status === "cancelled") throw new Error("This purchase order was cancelled.");
    if (po.closedAt) throw new Error("This purchase order is already closed.");
    const missing = po.items.reduce((a, it) => a + Math.max(0, it.quantityExpected - it.quantityReceived), 0);
    if (missing > 0 && !input.closeShort) {
      throw new Error(`${missing} unit(s) haven't arrived yet. Receive them first, or tick "close short" if the supplier won't send them.`);
    }
    tx.update(ref, {
      invoiceNumber,
      invoiceTotal: Math.round(input.invoiceTotal),
      status: "received",
      closedAt: serverTimestamp(),
      closedBy: input.userId ?? "",
      closedShort: missing > 0,
      updatedAt: serverTimestamp(),
    });
  });
}

/**
 * Undoes (part of) a receipt booked by mistake: takes the units back off the
 * PO line and out of stock, with an audit movement that names the receipt
 * being corrected. Blocked once the invoice is posted.
 */
export async function reverseReceipt(input: {
  poNumber: string;
  sku: string;
  quantity: number;
  /** The INBOUND movement being corrected (shown in the audit trail). */
  receiptMovementId: string;
  userId?: string;
  locationId?: string;
}): Promise<void> {
  const qty = Math.round(input.quantity);
  if (!(qty > 0)) throw new Error("Nothing to undo.");
  const db = getDb();
  const poRef = doc(db, "purchase_orders", input.poNumber);
  const movementRef = doc(collection(db, "stock_movements"));

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(poRef);
    if (!snap.exists()) throw new Error(`Purchase order "${input.poNumber}" does not exist.`);
    const po = poFromData(input.poNumber, snap.data());
    if (po.closedAt) throw new Error("The invoice for this order is posted, so receipts can't be undone. Use Adjust stock instead.");
    const item = po.items.find((it) => it.sku === input.sku);
    if (!item) throw new Error(`${input.sku} is not on ${input.poNumber}.`);
    if (qty > item.quantityReceived) throw new Error(`Only ${item.quantityReceived} of ${item.name} are booked as received.`);

    const items = po.items.map((it) => (it.sku === item.sku ? { ...it, quantityReceived: it.quantityReceived - qty } : it));

    // Reads happen inside this call; writes only after it.
    await applyMovementInTransaction(tx, movementRef, {
      type: "ADJUSTMENT",
      direction: "out",
      sku: item.sku,
      quantity: qty,
      referenceId: input.poNumber,
      userId: input.userId,
      locationId: input.locationId,
      reason: `Receiving correction (undo ${input.receiptMovementId})`,
    });

    tx.update(poRef, { items, status: computePOStatus(items), updatedAt: serverTimestamp() });
  });
}

/** Stock movements booked against a PO (receipts and corrections), newest first. */
export async function fetchPoMovements(poNumber: string): Promise<StockMovement[]> {
  const snap = await getDocs(query(collection(getDb(), "stock_movements"), where("referenceId", "==", poNumber)));
  return snap.docs.map(movementFromSnapshot).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

/**
 * Atomic sequence generator used for PO numbers. Callers never observe
 * duplicate sequences even when multiple operators create orders at once.
 */
async function withSequence(counterName: string, formatter: (seq: number) => string): Promise<string> {
  const db = getDb();
  const ref = doc(db, "counters", counterName);

  let value = "";
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const next = ((snap.exists() ? snap.data()?.count : 0) ?? 0) + 1;
    tx.set(ref, { count: next }, { merge: true });
    value = formatter(next);
  });

  return value;
}