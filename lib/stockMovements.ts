// ---------------------------------------------------------------------------
// lib/stockMovements.ts
//
// The audit-lockbox of the application. EVERY stock change (POS checkout,
// receiving bay inbound, shrink/loss adjustment) funnels through
// `recordMovement()` / `applyMovementsInTransaction()`, which update
// `products/{sku}.totalStock` inside a Firestore transaction and append an
// immutable `stock_movements/{id}` row.
//
// The movement collection is the source of truth for the analytics dashboard
// (activity stream, top movers, demand forecasting).
//
// Firestore rule of thumb: a transaction must perform ALL reads before ANY
// write. The helpers below are therefore two-phase — they read every product
// first, validate, and only then write — so they can be composed with other
// reads (e.g. a purchase order) as long as callers do their reads first.
// ---------------------------------------------------------------------------

import {
  collection,
  doc,
  runTransaction,
  serverTimestamp,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  type DocumentReference,
  type DocumentSnapshot,
  type QueryDocumentSnapshot,
  type Transaction,
} from "firebase/firestore";
import { getDb } from "./firebase";
import { clampQuantity } from "./utils";
import type { DailyDemand, Product, StockDirection, StockMovement, StockMovementType } from "./types";

export interface RecordMovementInput {
  type: StockMovementType;
  sku: string;
  /** Always a positive quantity — the sign comes from `type` / `direction`. */
  quantity: number;
  /**
   * ADJUSTMENT only: "in" adds stock, "out" removes it. Defaults to "in".
   * Ignored for INBOUND (always in) and OUTBOUND (always out).
   */
  direction?: StockDirection;
  /** PO number (INBOUND), receipt/picking id (OUTBOUND) or count-session id (ADJUSTMENT). */
  referenceId?: string;
  userId?: string;
  /** Shelf/bin where the movement occurred. */
  locationId?: string;
  /** Free text for ADJUSTMENT reasons: "shrinkage", "damage", "lost in transit"... */
  reason?: string;
  /** Scanner-captured EAN at time of movement. */
  ean?: string;
}

/** Error thrown when a movement would push stock below zero. */
export class InsufficientStockError extends Error {
  constructor(sku: string, requested: number, available: number) {
    super(`Insufficient stock for SKU "${sku}": requested ${requested}, available ${available}.`);
    this.name = "InsufficientStockError";
  }
}

/** Error thrown when the referenced SKU does not exist. */
export class UnknownProductError extends Error {
  constructor(sku: string) {
    super(`No product found for SKU "${sku}". Verify the barcode before proceeding.`);
    this.name = "UnknownProductError";
  }
}

/** Resolves whether a movement adds (+1) or removes (-1) stock. */
export function movementSign(m: Pick<RecordMovementInput, "type" | "direction">): 1 | -1 {
  if (m.type === "OUTBOUND") return -1;
  if (m.type === "ADJUSTMENT" && m.direction === "out") return -1;
  return 1;
}

/** Signed quantity of a recorded movement (negative = stock left the shelf). */
export function signedQuantity(m: Pick<StockMovement, "type" | "direction" | "quantity">): number {
  return movementSign(m) * m.quantity;
}

function movementFromData(id: string, data: Record<string, unknown>): StockMovement {
  const rawTimestamp = data.timestamp as { toDate?: () => Date } | null;
  const timestamp = rawTimestamp?.toDate?.();
  return {
    ...(data as unknown as StockMovement),
    id,
    timestamp: timestamp ? timestamp.toISOString() : (data.timestamp as string) ?? new Date().toISOString(),
  } as StockMovement;
}

/** Adapts a Firestore snapshot into a typed StockMovement. */
export function movementFromSnapshot(snap: QueryDocumentSnapshot): StockMovement {
  return movementFromData(snap.id, snap.data({ serverTimestamps: "estimate" }));
}

// ---------------------------------------------------------------------------
// Transaction-scoped writers
// ---------------------------------------------------------------------------

export interface PlannedMovement {
  movementRef: DocumentReference;
  input: RecordMovementInput;
}

/**
 * Applies several movements inside an already-open transaction.
 *
 * Phase 1 reads every distinct product once; phase 2 validates the combined
 * effect (two basket lines for the same SKU are summed) and writes the
 * product totals + one audit row per movement. Callers must finish their own
 * reads BEFORE calling this, and may only write afterwards.
 *
 * @throws InsufficientStockError | UnknownProductError
 */
export async function applyMovementsInTransaction(tx: Transaction, planned: PlannedMovement[]): Promise<void> {
  const db = getDb();

  // Validate quantities up front — no reads wasted on bad input.
  for (const { input } of planned) {
    if (clampQuantity(input.quantity) <= 0) throw new Error("Movement quantity must be a positive whole number.");
  }

  // ---- Phase 1: reads -----------------------------------------------------
  const skus = [...new Set(planned.map((p) => p.input.sku))];
  const snaps = new Map<string, DocumentSnapshot>();
  for (const sku of skus) {
    snaps.set(sku, await tx.get(doc(db, "products", sku)));
  }

  // ---- Validate + compute -------------------------------------------------
  const state = new Map<string, { total: number; byLocation: Record<string, number>; lastType: StockMovementType }>();
  for (const sku of skus) {
    const snap = snaps.get(sku)!;
    if (!snap.exists()) throw new UnknownProductError(sku);
    const product = snap.data() as Product;
    state.set(sku, {
      total: Number(product.totalStock ?? 0),
      byLocation: { ...(product.stockByLocation ?? {}) },
      lastType: product.lastMovementType ?? "ADJUSTMENT",
    });
  }

  for (const { input } of planned) {
    const qty = clampQuantity(input.quantity);
    const delta = movementSign(input) * qty;
    const s = state.get(input.sku)!;
    if (s.total + delta < 0) throw new InsufficientStockError(input.sku, qty, s.total);
    s.total += delta;
    s.lastType = input.type;
    if (input.locationId) {
      const next = (s.byLocation[input.locationId] ?? 0) + delta;
      s.byLocation[input.locationId] = next > 0 ? next : 0;
    }
  }

  // ---- Phase 2: writes ----------------------------------------------------
  for (const [sku, s] of state) {
    tx.update(doc(db, "products", sku), {
      totalStock: s.total,
      stockByLocation: s.byLocation,
      lastUpdated: serverTimestamp(),
      lastMovementType: s.lastType,
    });
  }

  for (const { movementRef, input } of planned) {
    tx.set(movementRef, {
      timestamp: serverTimestamp(),
      type: input.type,
      direction: movementSign(input) === 1 ? "in" : "out",
      sku: input.sku,
      quantity: clampQuantity(input.quantity),
      referenceId: input.referenceId ?? "",
      userId: input.userId ?? "",
      locationId: input.locationId ?? "",
      reason: input.reason ?? "",
      ean: input.ean ?? "",
    });
  }
}

/** Single-movement convenience wrapper around `applyMovementsInTransaction`. */
export async function applyMovementInTransaction(
  tx: Transaction,
  movementRef: DocumentReference,
  input: RecordMovementInput
): Promise<void> {
  await applyMovementsInTransaction(tx, [{ movementRef, input }]);
}

/** Reserves a new auto-id document reference in `stock_movements`. */
export function newMovementRef(): DocumentReference {
  return doc(collection(getDb(), "stock_movements"));
}

/** Builds the client-side echo of a committed movement. */
function committedMovement(id: string, input: RecordMovementInput): StockMovement {
  return {
    id,
    timestamp: new Date().toISOString(),
    type: input.type,
    direction: movementSign(input) === 1 ? "in" : "out",
    sku: input.sku,
    quantity: clampQuantity(input.quantity),
    referenceId: input.referenceId,
    userId: input.userId,
    locationId: input.locationId,
    reason: input.reason,
    ean: input.ean,
  };
}

/**
 * Atomically applies a stock movement:
 * 1. Reads the product (fails fast for unknown SKUs / missing barcodes).
 * 2. Rejects movements that would make stock negative.
 * 3. Writes the new total + per-location counts.
 * 4. Appends the immutable movement document for the audit trail.
 *
 * All steps run in ONE Firestore transaction, so two POS terminals scanning
 * the same product concurrently can never corrupt the count.
 *
 * @throws InsufficientStockError | UnknownProductError
 */
export async function recordMovement(input: RecordMovementInput): Promise<StockMovement> {
  const movementRef = newMovementRef();
  await runTransaction(getDb(), async (tx) => {
    await applyMovementInTransaction(tx, movementRef, input);
  });
  return committedMovement(movementRef.id, input);
}

/**
 * Stock correction for shrinkage/loss/damage (direction "out") or found
 * stock / count-up (direction "in"). `quantity` is always positive.
 */
export async function recordAdjustment(
  input: Omit<RecordMovementInput, "type"> & { reason: string; direction: StockDirection }
): Promise<StockMovement> {
  return recordMovement({ ...input, type: "ADJUSTMENT" });
}

// ---------------------------------------------------------------------------
// Reads / analytics aggregation
// ---------------------------------------------------------------------------

/** Fetches the `n` most recent movements across all SKUs (dashboard stream). */
export async function fetchRecentMovements(n = 50): Promise<StockMovement[]> {
  const db = getDb();
  const snap = await getDocs(
    query(collection(db, "stock_movements"), orderBy("timestamp", "desc"), limit(n))
  );
  return snap.docs.map(movementFromSnapshot);
}

/**
 * Full movement history for one product, newest first. Requires the
 * `stock_movements (sku ASC, timestamp DESC)` composite index declared in
 * firestore.indexes.json.
 */
export async function fetchSkuMovements(sku: string, max = 200): Promise<StockMovement[]> {
  const db = getDb();
  const snap = await getDocs(
    query(collection(db, "stock_movements"), where("sku", "==", sku), orderBy("timestamp", "desc"), limit(max))
  );
  return snap.docs.map(movementFromSnapshot);
}

/** Fetches recent OUTBOUND movements for one product (demand history). */
export async function fetchSkuSales(sku: string, since: Date = new Date(Date.now() - 30 * 86_400_000)): Promise<StockMovement[]> {
  const db = getDb();
  const snap = await getDocs(
    query(collection(db, "stock_movements"), where("sku", "==", sku), where("type", "==", "OUTBOUND"))
  );
  return snap.docs
    .map(movementFromSnapshot)
    .filter((m) => new Date(m.timestamp).getTime() >= since.getTime());
}

/**
 * Compresses a movement list into a per-day sold-quantity histogram used by
 * the forecasting engine. Non-sale days are omitted (driver: sparse stores).
 */
export function collectDailyDemand(movements: StockMovement[]): DailyDemand[] {
  const byDay = new Map<string, number>();
  for (const m of movements) {
    if (m.type !== "OUTBOUND") continue;
    const day = new Intl.DateTimeFormat("en-CA").format(new Date(m.timestamp)); // YYYY-MM-DD
    byDay.set(day, (byDay.get(day) ?? 0) + m.quantity);
  }
  return [...byDay.entries()]
    .map(([date, quantity]) => ({ date, quantity }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Per-SKU daily-demand histograms (sku -> date -> units sold). */
export function collectDailyDemandBySku(movements: StockMovement[]): Map<string, Record<string, number>> {
  const out = new Map<string, Record<string, number>>();
  for (const m of movements) {
    if (m.type !== "OUTBOUND") continue;
    const day = new Intl.DateTimeFormat("en-CA").format(new Date(m.timestamp));
    const hist = out.get(m.sku) ?? {};
    hist[day] = (hist[day] ?? 0) + m.quantity;
    out.set(m.sku, hist);
  }
  return out;
}
