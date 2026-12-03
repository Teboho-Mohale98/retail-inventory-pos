// ---------------------------------------------------------------------------
// components/InventoryTable.tsx
//
// Article master register with live stock health. Shares one real-time
// snapshot (`UseInventory`) so every row updates the instant a POS terminal
// or receiving bay changes anything.
//
// Features: search, category + status filters, sortable columns, CSV export
// of the current view, and optional per-row actions (history / edit / delete).
// ---------------------------------------------------------------------------

"use client";

import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Download, History, PackageSearch, Pencil, Trash2 } from "lucide-react";
import { useInventory } from "@/hooks/useInventory";
import { isLowStock, isOutOfStock, stockStatusOf } from "@/lib/products";
import { centsToInput, downloadCsv, formatMoney, toCsv } from "@/lib/utils";
import type { Product, StockStatus } from "@/lib/types";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export interface InventoryTableProps {
  inventory: ReturnType<typeof useInventory>;
  /** Restrict to a category ("all" shows everything). */
  category?: string;
  /** Show/hide the per-location breakdown column. */
  showLocations?: boolean;
  /** Show the CSV export button. */
  canExport?: boolean;
  /** Row actions; a button is only rendered when its handler is provided. */
  onEdit?: (product: Product) => void;
  onDelete?: (product: Product) => void;
  onHistory?: (product: Product) => void;
}

type SortKey = "sku" | "name" | "category" | "price" | "costPrice" | "totalStock" | "minStockThreshold" | "value" | "status";
type StatusFilter = "all" | StockStatus;

const STATUS_RANK: Record<StockStatus, number> = { out_of_stock: 0, low_stock: 1, in_stock: 2 };
const STATUS_LABEL: Record<StockStatus, string> = { out_of_stock: "Out of stock", low_stock: "Low stock", in_stock: "In stock" };

function sortValue(p: Product, key: SortKey): string | number {
  switch (key) {
    case "value":
      return p.totalStock * p.costPrice;
    case "status":
      return STATUS_RANK[stockStatusOf(p)];
    case "sku":
    case "name":
    case "category":
      return (p[key] ?? "").toLowerCase();
    default:
      return Number(p[key] ?? 0);
  }
}

/** Small status pill derived from threshold logic. */
function StockStatusBadge({ product }: { product: Product }) {
  const status = stockStatusOf(product);
  const variant = status === "out_of_stock" ? "destructive" : status === "low_stock" ? "warning" : "success";
  return <Badge variant={variant}>{STATUS_LABEL[status]}</Badge>;
}

/** Live article register with search, filters, sorting and export. */
export function InventoryTable({
  inventory,
  category = "all",
  showLocations = false,
  canExport = false,
  onEdit,
  onDelete,
  onHistory,
}: InventoryTableProps) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "name", dir: "asc" });
  const { productList: list, loading, error } = inventory;
  const hasActions = Boolean(onEdit || onDelete || onHistory);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = list.filter((p) => {
      if (category !== "all" && p.category !== category) return false;
      if (status !== "all" && stockStatusOf(p) !== status) return false;
      if (!q) return true;
      return (
        (p.name ?? "").toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.ean ?? "").includes(q) ||
        (p.category ?? "").toLowerCase().includes(q) ||
        (p.brand ?? "").toLowerCase().includes(q)
      );
    });
    const factor = sort.dir === "asc" ? 1 : -1;
    return rows.sort((a, b) => {
      const va = sortValue(a, sort.key);
      const vb = sortValue(b, sort.key);
      if (va < vb) return -1 * factor;
      if (va > vb) return 1 * factor;
      return a.sku.localeCompare(b.sku);
    });
  }, [list, query, category, status, sort]);

  const totals = useMemo(
    () =>
      filtered.reduce(
        (acc, p) => ({ units: acc.units + p.totalStock, cost: acc.cost + p.totalStock * p.costPrice }),
        { units: 0, cost: 0 }
      ),
    [filtered]
  );

  const toggleSort = (key: SortKey) =>
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));

  const exportCsv = () => {
    const headers = [
      "SKU", "Name", "EAN", "Category", "Brand", "Unit", "Selling price (R)", "Cost price (R)",
      "Stock", "Min threshold", "Stock value at cost (R)", "Status", "Shelves",
    ];
    const rows = filtered.map((p) => [
      p.sku, p.name, p.ean, p.category, p.brand ?? "", p.unit ?? "", centsToInput(p.price), centsToInput(p.costPrice),
      p.totalStock, p.minStockThreshold, centsToInput(p.totalStock * p.costPrice), STATUS_LABEL[stockStatusOf(p)],
      Object.entries(p.stockByLocation ?? {}).filter(([, q]) => q > 0).map(([loc, q]) => `${loc}:${q}`).join(" "),
    ]);
    const stamp = new Intl.DateTimeFormat("en-CA").format(new Date());
    downloadCsv(`inventory-${stamp}.csv`, toCsv(headers, rows));
  };

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Real-time sync interrupted</AlertTitle>
        <AlertDescription>{error.message}. Reconnecting…</AlertDescription>
      </Alert>
    );
  }

  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  const SortHead = ({ k, children, className }: { k: SortKey; children: React.ReactNode; className?: string }) => {
    const active = sort.key === k;
    const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <TableHead className={className} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
        <button
          type="button"
          onClick={() => toggleSort(k)}
          className={`inline-flex items-center gap-1 hover:text-foreground ${active ? "text-foreground" : ""}`}
        >
          {children}
          <Icon className="h-3 w-3" />
        </button>
      </TableHead>
    );
  };

  return (
    <Card>
      <CardContent className="pt-6">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Input
            placeholder="Search name, SKU, EAN, brand or category…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="max-w-sm"
          />
          <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All stock levels</SelectItem>
              <SelectItem value="in_stock">In stock</SelectItem>
              <SelectItem value="low_stock">Low stock</SelectItem>
              <SelectItem value="out_of_stock">Out of stock</SelectItem>
            </SelectContent>
          </Select>
          {canExport && (
            <Button variant="outline" size="sm" onClick={exportCsv} disabled={filtered.length === 0}>
              <Download className="h-4 w-4" /> Export CSV
            </Button>
          )}
          <span className="ml-auto text-sm text-muted-foreground">
            {filtered.length} of {list.length} SKUs · {totals.units} units · {formatMoney(totals.cost)} at cost
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-16 text-muted-foreground">
            <PackageSearch className="h-8 w-8" />
            <p className="text-sm">
              {list.length === 0 ? "No products yet — create the first article." : "No products match your filter."}
            </p>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <SortHead k="sku">SKU</SortHead>
                <SortHead k="name">Name</SortHead>
                <TableHead>EAN</TableHead>
                <SortHead k="category">Category</SortHead>
                <SortHead k="price">Price</SortHead>
                <SortHead k="costPrice">Cost</SortHead>
                <SortHead k="totalStock" className="text-right">Stock</SortHead>
                <SortHead k="minStockThreshold" className="text-right">Threshold</SortHead>
                <SortHead k="value" className="text-right">Value @ cost</SortHead>
                {showLocations && <TableHead>Shelves</TableHead>}
                <SortHead k="status">Status</SortHead>
                {hasActions && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((product) => (
                <TableRow key={product.sku}>
                  <TableCell className="font-mono text-xs">{product.sku}</TableCell>
                  <TableCell className="max-w-[240px] truncate font-medium">{product.name}</TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">{product.ean}</TableCell>
                  <TableCell>{product.category}</TableCell>
                  <TableCell className="whitespace-nowrap">{formatMoney(product.price)}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{formatMoney(product.costPrice)}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{product.totalStock}</TableCell>
                  <TableCell className="text-right tabular-nums">{product.minStockThreshold}</TableCell>
                  <TableCell className="whitespace-nowrap text-right tabular-nums text-muted-foreground">
                    {formatMoney(product.totalStock * product.costPrice)}
                  </TableCell>
                  {showLocations && (
                    <TableCell className="text-xs">
                      {Object.entries(product.stockByLocation ?? {})
                        .filter(([, qty]) => qty > 0)
                        .map(([loc, qty]) => `${loc}:${qty}`)
                        .join(", ") || "—"}
                    </TableCell>
                  )}
                  <TableCell>
                    <StockStatusBadge product={product} />
                  </TableCell>
                  {hasActions && (
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        {onHistory && (
                          <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => onHistory(product)} aria-label={`Stock history for ${product.name}`} title="Stock history">
                            <History className="h-4 w-4" />
                          </Button>
                        )}
                        {onEdit && (
                          <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => onEdit(product)} aria-label={`Edit ${product.name}`} title="Edit">
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                        {onDelete && (
                          <Button size="icon" variant="ghost" className="h-8 w-8 text-destructive" onClick={() => onDelete(product)} aria-label={`Delete ${product.name}`} title="Delete">
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

export { isLowStock, isOutOfStock };
