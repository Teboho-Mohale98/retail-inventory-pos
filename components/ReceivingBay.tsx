// ---------------------------------------------------------------------------
// components/ReceivingBay.tsx
//
// Inbound dock. The full flow for a delivery:
//   1. Pick an open purchase order (or one waiting for its invoice).
//   2. Book goods in: scan barcodes (USB scanner or camera), type a barcode /
//      SKU, or press "Receive" on a line. Each scan adds 1 to the pending
//      quantity; "Book in" posts it to the PO and to stock in one transaction,
//      on the shelf chosen under "Put away to".
//   3. Fix mistakes with "Undo" on any receipt in the history.
//   4. Post the supplier invoice (number + total) to run 3-way matching and
//      close the order — or close it short if the supplier won't send the rest.
//
// Over-receipts are blocked in the transaction; every failure says why.
// ---------------------------------------------------------------------------

"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, History, PackageCheck, ScanLine, TriangleAlert, Undo2, XCircle } from "lucide-react";
import { usePurchaseOrders } from "@/hooks/usePurchaseOrders";
import { useInventory } from "@/hooks/useInventory";
import { useAuth } from "@/hooks/useAuth";
import { evaluateThreeWayMatch, fetchPoMovements, receivedValue } from "@/lib/purchaseOrders";
import { DEFAULT_LOCATIONS, THREE_WAY_MATCH_TOLERANCE_PERCENT } from "@/lib/constants";
import { centsToInput, formatDate, formatDateTime, formatMoney, inputToCents } from "@/lib/utils";
import { BarcodeScanner, type ScanSource } from "@/components/BarcodeScanner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { PurchaseOrder, PurchaseOrderItem, StockMovement } from "@/lib/types";
import type { ThreeWayMatchResult } from "@/lib/purchaseOrders";

type Feedback = { tone: "success" | "error"; title: string; text: string } | null;

const remainingOf = (it: PurchaseOrderItem) => Math.max(0, it.quantityExpected - it.quantityReceived);
const stripZeros = (s: string) => s.replace(/^0+/, "");
const todayIso = () => new Intl.DateTimeFormat("en-CA").format(new Date());

export function ReceivingBay() {
  const { orders, openOrders, awaitingInvoice, loading, receiveLine, completeOrder, undoReceipt, busy, getMatchReport } =
    usePurchaseOrders();
  const inventory = useInventory(20);
  const { user, profile } = useAuth();

  const [activePo, setActivePo] = useState<string | null>(null);
  const [pending, setPending] = useState<{ sku: string; qty: number } | null>(null);
  const [locationId, setLocationId] = useState<string>("wh-main");
  const [code, setCode] = useState("");
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [history, setHistory] = useState<StockMovement[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [invoice, setInvoice] = useState("");
  const [invoiceTotal, setInvoiceTotal] = useState("");
  const [closeShort, setCloseShort] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);

  // Default put-away shelf: the person's own location if it's a known shelf.
  useEffect(() => {
    const own = profile?.defaultLocationId;
    if (own && DEFAULT_LOCATIONS.some((l) => l.id === own)) setLocationId(own);
  }, [profile?.defaultLocationId]);

  const selected: PurchaseOrder | null = useMemo(
    () => orders.find((o) => o.poNumber === activePo) ?? null,
    [orders, activePo]
  );
  const match: ThreeWayMatchResult | null = selected ? getMatchReport(selected) : null;
  const pendingItem = selected?.items.find((it) => it.sku === pending?.sku) ?? null;
  const missingUnits = selected ? selected.items.reduce((a, it) => a + remainingOf(it), 0) : 0;
  const closed = !!selected?.closedAt;

  const refreshHistory = useCallback(async (poNumber: string) => {
    try {
      setHistory(await fetchPoMovements(poNumber));
      setHistoryError(null);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : "Could not load receipts.");
    }
  }, []);

  const pick = (poNumber: string) => {
    setActivePo(poNumber);
    setPending(null);
    setFeedback(null);
    setCode("");
    setInvoice("");
    setInvoiceTotal("");
    setCloseShort(false);
    setConfirmAll(false);
    setHistory([]);
    void refreshHistory(poNumber);
  };

  // Keep the history fresh when someone else books goods on this PO.
  const receivedSignature = selected?.items.map((i) => i.quantityReceived).join(",");
  useEffect(() => {
    if (activePo) void refreshHistory(activePo);
  }, [activePo, receivedSignature, refreshHistory]);

  /** Resolves a scanned / typed code (EAN, SKU, optional `|qty`) to a PO line. */
  const findLine = useCallback(
    (raw: string): { line: PurchaseOrderItem; qty: number } | { error: string } => {
      if (!selected) return { error: "Pick a purchase order first." };
      const [codePart, qtyPart] = raw.trim().split("|");
      const value = (codePart ?? "").trim().toUpperCase();
      if (!value) return { error: "Type or scan a barcode." };
      const qty = qtyPart ? Math.max(1, parseInt(qtyPart, 10) || 1) : 1;
      const digits = /^\d+$/.test(value) ? stripZeros(value) : null;
      const line = selected.items.find(
        (it) => it.sku.toUpperCase() === value || (digits !== null && stripZeros(it.ean ?? "") === digits)
      );
      if (!line) return { error: `${value} isn't on ${selected.poNumber}. Check the delivery note — it may belong to another order.` };
      return { line, qty };
    },
    [selected]
  );

  /** Adds `qty` units of a line to the pending booking (capped at what's still due). */
  const queue = useCallback(
    (line: PurchaseOrderItem, qty: number, mode: "add" | "set") => {
      const remaining = remainingOf(line);
      if (remaining === 0) {
        setFeedback({ tone: "error", title: "Already complete", text: `All ${line.quantityExpected} × ${line.name} have been received.` });
        return;
      }
      setPending((prev) => {
        const base = mode === "add" && prev?.sku === line.sku ? prev.qty : 0;
        return { sku: line.sku, qty: Math.min(remaining, base + qty) };
      });
      setFeedback(null);
    },
    []
  );

  const handleCode = useCallback(
    (raw: string) => {
      if (closed) return;
      const found = findLine(raw);
      if ("error" in found) {
        setFeedback({ tone: "error", title: "Not on this order", text: found.error });
        return;
      }
      queue(found.line, found.qty, "add");
    },
    [closed, findLine, queue]
  );

  const onScan = useCallback((scanned: string, _source: ScanSource) => handleCode(scanned), [handleCode]);

  const bookIn = async () => {
    if (!selected || !pending || !pendingItem || pending.qty <= 0) return;
    try {
      await receiveLine({
        poNumber: selected.poNumber,
        sku: pending.sku,
        quantityReceived: pending.qty,
        scannerEan: pendingItem.ean,
        userId: user?.uid,
        locationId,
      });
      const shelf = DEFAULT_LOCATIONS.find((l) => l.id === locationId)?.name ?? locationId;
      setFeedback({ tone: "success", title: "Booked in", text: `${pending.qty} × ${pendingItem.name} added to stock on ${shelf}.` });
      setPending(null);
    } catch (err) {
      setFeedback({ tone: "error", title: "Not received", text: err instanceof Error ? err.message : "Receive failed." });
    }
  };

  const receiveAll = async () => {
    if (!selected) return;
    setConfirmAll(false);
    let units = 0;
    for (const line of selected.items) {
      const qty = remainingOf(line);
      if (qty === 0) continue;
      try {
        await receiveLine({ poNumber: selected.poNumber, sku: line.sku, quantityReceived: qty, scannerEan: line.ean, userId: user?.uid, locationId });
        units += qty;
      } catch (err) {
        setFeedback({
          tone: "error",
          title: "Stopped part-way",
          text: `Booked ${units} unit(s), then ${line.name} failed: ${err instanceof Error ? err.message : "unknown error"}`,
        });
        return;
      }
    }
    setPending(null);
    setFeedback({ tone: "success", title: "Everything booked in", text: `${units} unit(s) added to stock.` });
  };

  const undo = async (m: StockMovement) => {
    if (!selected) return;
    const line = selected.items.find((it) => it.sku === m.sku);
    const qty = Math.min(m.quantity, line?.quantityReceived ?? 0);
    if (qty <= 0) return;
    try {
      await undoReceipt({
        poNumber: selected.poNumber,
        sku: m.sku,
        quantity: qty,
        receiptMovementId: m.id,
        userId: user?.uid,
        locationId: m.locationId || undefined,
      });
      setFeedback({ tone: "success", title: "Receipt undone", text: `${qty} × ${line?.name ?? m.sku} taken back off the order and out of stock.` });
    } catch (err) {
      setFeedback({ tone: "error", title: "Couldn't undo", text: err instanceof Error ? err.message : "Undo failed." });
    }
  };

  const invoiceCents = inputToCents(invoiceTotal);
  const preview: ThreeWayMatchResult | null = selected
    ? evaluateThreeWayMatch({
        ...selected,
        invoiceNumber: invoice.trim() || undefined,
        invoiceTotal: Number.isFinite(invoiceCents) ? invoiceCents : undefined,
        closedAt: closeShort ? "preview" : selected.closedAt,
      })
    : null;
  const canClose = !!selected && !closed && invoice.trim() !== "" && Number.isFinite(invoiceCents) && (missingUnits === 0 || closeShort);

  const postInvoice = async () => {
    if (!selected || !canClose) return;
    try {
      await completeOrder({
        poNumber: selected.poNumber,
        invoiceNumber: invoice,
        invoiceTotal: invoiceCents,
        userId: user?.uid,
        closeShort: missingUnits > 0 && closeShort,
      });
      setFeedback({
        tone: "success",
        title: "Order closed",
        text: `${selected.poNumber} closed with invoice ${invoice.trim()}. 3-way match: ${preview?.status ?? "—"}.`,
      });
    } catch (err) {
      setFeedback({ tone: "error", title: "Couldn't close the order", text: err instanceof Error ? err.message : "Close failed." });
    }
  };

  // IDs of receipts that were already undone (their correction names them).
  const undoneIds = new Set(
    history.filter((m) => m.type === "ADJUSTMENT").map((m) => /undo ([^)]+)\)/.exec(m.reason ?? "")?.[1]).filter(Boolean) as string[]
  );

  if (loading) {
    return <p className="py-16 text-center text-sm text-muted-foreground">Loading purchase orders…</p>;
  }

  if (openOrders.length === 0 && awaitingInvoice.length === 0 && !selected) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-16 text-center">
          <PackageCheck className="h-10 w-10 text-muted-foreground" />
          <CardTitle>Nothing to receive</CardTitle>
          <CardDescription>
            There are no open purchase orders. Someone with the Purchase orders right can create one on the Purchase Orders page.
          </CardDescription>
        </CardContent>
      </Card>
    );
  }

  const OrderButton = ({ po }: { po: PurchaseOrder }) => {
    const due = po.items.reduce((a, i) => a + remainingOf(i), 0);
    const overdue = !!po.expectedDelivery && po.expectedDelivery < todayIso() && due > 0;
    return (
      <button
        type="button"
        onClick={() => pick(po.poNumber)}
        aria-pressed={activePo === po.poNumber}
        className={`w-full rounded-md border p-3 text-left transition-colors ${activePo === po.poNumber ? "border-primary bg-primary/5" : "hover:bg-muted/50"}`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-sm font-semibold">{po.poNumber}</span>
          {overdue ? (
            <Badge variant="destructive">Overdue</Badge>
          ) : (
            <Badge variant={po.status === "partial" ? "warning" : po.status === "received" ? "success" : "secondary"}>
              {po.status === "received" ? "needs invoice" : po.status}
            </Badge>
          )}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{po.vendor}</p>
        <p className="text-xs text-muted-foreground">
          {po.items.reduce((a, i) => a + i.quantityReceived, 0)}/{po.items.reduce((a, i) => a + i.quantityExpected, 0)} units in
          {po.expectedDelivery ? ` · due ${formatDate(po.expectedDelivery)}` : ""}
        </p>
      </button>
    );
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <Alert variant={feedback.tone === "error" ? "destructive" : "default"} role="status">
          <AlertTitle>{feedback.title}</AlertTitle>
          <AlertDescription>{feedback.text}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* ------------------------------------------------- PO board */}
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">To receive</CardTitle>
              <CardDescription>Orders still waiting for goods.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {openOrders.length === 0 ? (
                <p className="text-sm text-muted-foreground">No deliveries expected.</p>
              ) : (
                [...openOrders]
                  .sort((a, b) => (a.expectedDelivery || "9999").localeCompare(b.expectedDelivery || "9999"))
                  .map((po) => <OrderButton key={po.poNumber} po={po} />)
              )}
            </CardContent>
          </Card>

          {awaitingInvoice.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Waiting for invoice</CardTitle>
                <CardDescription>All goods in — post the supplier invoice to close.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                {awaitingInvoice.map((po) => (
                  <OrderButton key={po.poNumber} po={po} />
                ))}
              </CardContent>
            </Card>
          )}
        </div>

        {/* ------------------------------------------------- receiving deck */}
        <div className="space-y-6 lg:col-span-2">
          {!selected ? (
            <Card>
              <CardContent className="py-16 text-center text-sm text-muted-foreground">
                Select a purchase order to start receiving.
              </CardContent>
            </Card>
          ) : (
            <>
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <CardTitle className="font-mono">{selected.poNumber}</CardTitle>
                      <CardDescription>
                        {selected.vendor}
                        {selected.expectedDelivery ? ` · due ${formatDate(selected.expectedDelivery)}` : ""}
                        {selected.invoiceNumber ? ` · invoice ${selected.invoiceNumber}` : ""}
                      </CardDescription>
                      {selected.note && <p className="mt-1 text-sm">Note: {selected.note}</p>}
                    </div>
                    <MatchBadge match={match} />
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  {closed ? (
                    <Alert>
                      <AlertTitle>Closed {selected.closedAt && selected.closedAt !== "preview" ? formatDate(selected.closedAt) : ""}</AlertTitle>
                      <AlertDescription>
                        Invoice {selected.invoiceNumber}
                        {selected.invoiceTotal !== undefined ? ` for ${formatMoney(selected.invoiceTotal)}` : ""} · goods received{" "}
                        {formatMoney(receivedValue(selected))}
                        {selected.closedShort ? " · closed short (supplier didn't send everything)" : ""}. {match?.note ?? ""}
                      </AlertDescription>
                    </Alert>
                  ) : (
                    <div className="space-y-3 rounded-md border bg-muted/40 p-3">
                      <div className="flex flex-wrap items-end gap-3">
                        <div className="w-52">
                          <Label className="mb-1 block text-xs text-muted-foreground">Put away to</Label>
                          <Select value={locationId} onValueChange={setLocationId}>
                            <SelectTrigger aria-label="Shelf to put goods away to">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {DEFAULT_LOCATIONS.map((l) => (
                                <SelectItem key={l.id} value={l.id}>
                                  {l.name} ({l.shelf})
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <form
                          className="flex min-w-[240px] flex-1 items-end gap-2"
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleCode(code);
                            setCode("");
                          }}
                        >
                          <div className="flex-1">
                            <Label htmlFor="receive-code" className="mb-1 block text-xs text-muted-foreground">
                              Type a barcode or SKU (add |qty for several)
                            </Label>
                            <Input id="receive-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="6001234567890 or 6001234567890|12" autoComplete="off" />
                          </div>
                          <Button type="submit" variant="secondary" disabled={!code.trim()}>
                            <ScanLine className="h-4 w-4" /> Add
                          </Button>
                        </form>
                      </div>

                      <BarcodeScanner onScan={onScan} label={`Scan items for ${selected.poNumber}`} />

                      {pending && pendingItem && (
                        <div className="flex flex-wrap items-end gap-3 border-t pt-3">
                          <div className="min-w-[160px] flex-1">
                            <p className="text-sm font-medium">{pendingItem.name}</p>
                            <p className="text-xs text-muted-foreground">
                              <span className="font-mono">{pendingItem.sku}</span> · {remainingOf(pendingItem)} still due
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <Button size="icon" variant="outline" aria-label="One less" onClick={() => setPending((p) => (p ? { ...p, qty: Math.max(1, p.qty - 1) } : p))}>
                              −
                            </Button>
                            <Input
                              type="number"
                              min={1}
                              max={remainingOf(pendingItem)}
                              value={pending.qty}
                              onChange={(e) => {
                                const n = Math.floor(Number(e.target.value));
                                setPending((p) => (p ? { ...p, qty: Math.min(remainingOf(pendingItem), Math.max(1, Number.isFinite(n) ? n : 1)) } : p));
                              }}
                              className="w-20 text-center"
                              aria-label="Quantity to book in"
                            />
                            <Button size="icon" variant="outline" aria-label="One more" onClick={() => setPending((p) => (p ? { ...p, qty: Math.min(remainingOf(pendingItem), p.qty + 1) } : p))}>
                              +
                            </Button>
                          </div>
                          <Button variant="ghost" onClick={() => setPending(null)}>
                            Cancel
                          </Button>
                          <Button variant="success" onClick={() => void bookIn()} disabled={busy}>
                            {busy ? "Booking in…" : `Book in ${pending.qty}`}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* line progress */}
                  <div className="space-y-3">
                    {selected.items.map((item) => {
                      const remaining = remainingOf(item);
                      const pct = item.quantityExpected > 0 ? Math.round((item.quantityReceived / item.quantityExpected) * 100) : 0;
                      return (
                        <div key={item.sku} className={`rounded-md border p-3 ${pending?.sku === item.sku ? "border-primary" : ""}`}>
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">{item.name}</p>
                              <p className="font-mono text-xs text-muted-foreground">
                                {item.sku}
                                {item.ean ? ` · EAN ${item.ean}` : ""} · {formatMoney(item.unitPrice)} each
                              </p>
                            </div>
                            <div className="flex items-center gap-3">
                              <div className="text-right">
                                <p className="text-sm font-semibold tabular-nums">
                                  {item.quantityReceived}/{item.quantityExpected}
                                  {remaining === 0 && <CheckCircle2 className="ml-1 inline h-4 w-4 text-success" aria-label="complete" />}
                                </p>
                                <p className="text-xs text-muted-foreground">{remaining > 0 ? `${remaining} to come` : "complete"}</p>
                              </div>
                              {!closed && remaining > 0 && (
                                <Button size="sm" variant="outline" onClick={() => queue(item, remaining, "set")}>
                                  Receive
                                </Button>
                              )}
                            </div>
                          </div>
                          <Progress value={pct} className="mt-2" />
                        </div>
                      );
                    })}
                  </div>

                  {!closed && missingUnits > 0 && (
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {confirmAll ? (
                        <>
                          <span className="text-sm">
                            Book in all {missingUnits} remaining unit(s) to {DEFAULT_LOCATIONS.find((l) => l.id === locationId)?.name}?
                          </span>
                          <Button variant="ghost" size="sm" onClick={() => setConfirmAll(false)}>
                            No
                          </Button>
                          <Button variant="success" size="sm" onClick={() => void receiveAll()} disabled={busy}>
                            Yes, book in everything
                          </Button>
                        </>
                      ) : (
                        <Button variant="outline" size="sm" onClick={() => setConfirmAll(true)} disabled={busy}>
                          Everything arrived — receive all remaining
                        </Button>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* invoice + 3-way matching */}
              {!closed && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Supplier invoice &amp; 3-way match</CardTitle>
                    <CardDescription>
                      Checks ordered vs received quantities and the invoice total vs goods received (±{THREE_WAY_MATCH_TOLERANCE_PERCENT}%), then closes the order.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="invoice-no" className="mb-1 block">Invoice number</Label>
                        <Input id="invoice-no" value={invoice} onChange={(e) => setInvoice(e.target.value)} placeholder="e.g. INV-2026-4417" />
                      </div>
                      <div>
                        <Label htmlFor="invoice-total" className="mb-1 block">Invoice total (R)</Label>
                        <Input
                          id="invoice-total"
                          inputMode="decimal"
                          value={invoiceTotal}
                          onChange={(e) => setInvoiceTotal(e.target.value)}
                          placeholder={centsToInput(receivedValue(selected))}
                        />
                        <p className="mt-1 text-xs text-muted-foreground">Goods received so far: {formatMoney(receivedValue(selected))}</p>
                      </div>
                    </div>

                    {missingUnits > 0 && (
                      <label className="flex items-start gap-2 rounded-md border p-3 text-sm">
                        <input type="checkbox" className="mt-0.5" checked={closeShort} onChange={(e) => setCloseShort(e.target.checked)} />
                        <span>
                          The supplier won&apos;t send the remaining {missingUnits} unit(s) — close this order short.
                          <span className="block text-xs text-muted-foreground">Leave unticked while you still expect the rest.</span>
                        </span>
                      </label>
                    )}

                    {preview && invoice.trim() && Number.isFinite(invoiceCents) && (
                      <div className="space-y-1 rounded-md bg-muted/50 p-3 text-xs">
                        {preview.lines.map((l) => (
                          <p key={l.sku} className="flex justify-between gap-2">
                            <span className="font-mono">{l.sku}</span>
                            <span className={l.matched ? "text-success" : "text-destructive"}>
                              received {l.received} of {l.expected} {l.matched ? "✓" : "— outside tolerance"}
                            </span>
                          </p>
                        ))}
                        <p className="flex justify-between gap-2">
                          <span>Invoice vs goods received</span>
                          <span className={preview.amountMatched ? "text-success" : "text-destructive"}>
                            {formatMoney(invoiceCents)} vs {formatMoney(preview.receivedValue)} {preview.amountMatched ? "✓" : "— doesn't match"}
                          </span>
                        </p>
                        <p className="pt-1 font-medium">
                          Result: {preview.status === "matched" ? "Matched" : preview.status === "mismatch" ? "Mismatch (you can still close; it stays flagged)" : preview.note}
                        </p>
                      </div>
                    )}

                    <div className="flex justify-end">
                      <Button onClick={() => void postInvoice()} disabled={!canClose || busy}>
                        Post invoice &amp; close order
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* receipts history */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <History className="h-4 w-4" /> Receipts on this order
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {historyError ? (
                    <p className="text-sm text-destructive">{historyError}</p>
                  ) : history.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Nothing booked in yet.</p>
                  ) : (
                    <ul className="divide-y">
                      {history.map((m) => {
                        const line = selected.items.find((it) => it.sku === m.sku);
                        const isReceipt = m.type === "INBOUND";
                        const canUndo = isReceipt && !closed && !undoneIds.has(m.id) && (line?.quantityReceived ?? 0) > 0;
                        const shelf = DEFAULT_LOCATIONS.find((l) => l.id === m.locationId)?.name;
                        return (
                          <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                            <div>
                              <p>
                                <span className={isReceipt ? "font-medium text-success" : "font-medium text-destructive"}>
                                  {isReceipt ? `+${m.quantity}` : `−${m.quantity}`}
                                </span>{" "}
                                {line?.name ?? m.sku}
                                {!isReceipt && <span className="text-muted-foreground"> (undone)</span>}
                                {isReceipt && undoneIds.has(m.id) && <span className="text-muted-foreground"> · undone</span>}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {formatDateTime(m.timestamp)}
                                {shelf ? ` · ${shelf}` : ""}
                              </p>
                            </div>
                            {canUndo && (
                              <Button size="sm" variant="ghost" onClick={() => void undo(m)} disabled={busy}>
                                <Undo2 className="h-3.5 w-3.5" /> Undo
                              </Button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>

      {inventory.offline && (
        <Alert variant="warning">
          <AlertTitle>Offline</AlertTitle>
          <AlertDescription>Can&apos;t reach the server. Bookings need a connection — reconnect and try again.</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function MatchBadge({ match }: { match: ThreeWayMatchResult | null }) {
  if (!match) return null;
  if (match.status === "matched")
    return (
      <Badge variant="success">
        <CheckCircle2 className="mr-1 h-3 w-3" /> Matched
      </Badge>
    );
  if (match.status === "mismatch")
    return (
      <Badge variant="destructive">
        <XCircle className="mr-1 h-3 w-3" /> Mismatch
      </Badge>
    );
  return (
    <Badge variant="warning">
      <TriangleAlert className="mr-1 h-3 w-3" /> Pending
    </Badge>
  );
}
