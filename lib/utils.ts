// ---------------------------------------------------------------------------
// lib/utils.ts
//
// Framework-agnostic helpers shared by hooks, components and lib modules:
// class name merging, currency/quantity formatting, EAN-13 checksum logic and
// barcode input parsing.
// ---------------------------------------------------------------------------

import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Merges Tailwind classes without conflicts. Uses `clsx` for conditional
 * classes and `tailwind-merge` to resolve duplicates.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** ISO 4217 currency code used across the app (South African Rand). */
export const CURRENCY = "ZAR";
const MONEY_LOCALE = "en-ZA";

/**
 * Formats a minor-unit (integer cents) value as a localized currency string,
 * e.g. `4999` -> `R 49,99`.
 *
 * @param value amount in cents (integer) OR an already-decimal amount.
 * @param asMoney when true, interprets `value` as minor units (cents).
 */
export function formatMoney(value: number, asMoney = true): string {
  const amount = asMoney ? value / 100 : value;
  return new Intl.NumberFormat(MONEY_LOCALE, {
    style: "currency",
    currency: CURRENCY,
    minimumFractionDigits: 2,
  }).format(amount);
}

/** Cents -> plain decimal string for editable inputs, e.g. `4999` -> `"49.99"`. */
export function centsToInput(cents: number | undefined | null): string {
  if (cents === undefined || cents === null || !Number.isFinite(cents)) return "";
  return (cents / 100).toFixed(2);
}

/**
 * Parses a user-typed Rand amount into integer cents. Accepts `49.99`,
 * `49,99`, `R 49.99` and `1 299.50`. Returns `NaN` for unparseable input.
 */
export function inputToCents(input: string | number): number {
  if (typeof input === "number") return Number.isFinite(input) ? Math.round(input * 100) : NaN;
  const cleaned = input.replace(/[R\s]/gi, "").replace(",", ".");
  if (cleaned === "" || !/^-?\d*\.?\d*$/.test(cleaned)) return NaN;
  const value = Number(cleaned);
  return Number.isFinite(value) ? Math.round(value * 100) : NaN;
}

// ------------------------------- CSV export --------------------------------

/** Escapes one CSV cell (RFC 4180) and neutralises spreadsheet formulas. */
function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  // Prevent CSV/formula injection when the file is opened in Excel/Sheets.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Builds CSV text from a header row and data rows. */
export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}

/** Triggers a browser download of `text` as a UTF-8 CSV file. */
export function downloadCsv(filename: string, text: string): void {
  // BOM so Excel opens UTF-8 text (e.g. accented product names) correctly.
  const blob = new Blob(["﻿", text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Parses a date-ish value; null when missing or invalid. */
function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Formats an ISO date string into a compact, shipment-friendly date.
 * Returns "—" for a missing/invalid date instead of throwing (a Firestore
 * serverTimestamp is briefly null right after a write).
 */
export function formatDate(iso: string | number | Date | null | undefined): string {
  const d = toDate(iso);
  if (!d) return "—";
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
  }).format(d);
}

/** Formats an ISO date string into a time-of-day string ("—" if invalid). */
export function formatTime(iso: string | number | Date | null | undefined): string {
  const d = toDate(iso);
  if (!d) return "—";
  return new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(d);
}

/** Formats an ISO timestamp into `Sep 21, 14:32:05` style. */
export function formatDateTime(iso: string | number | Date | null | undefined): string {
  if (!toDate(iso)) return "—";
  return `${formatDate(iso)}, ${formatTime(iso)}`;
}

/** Adds leading zeros until the value is `width` characters long. */
export function pad(value: string | number, width = 12): string {
  return String(value).padStart(width, "0");
}

// ---------------------------- EAN-13 checksum ------------------------------

/**
 * Computes the EAN-13 check digit for the first 12 digits of a code.
 * Throws when the input cannot form a valid EAN prefix.
 *
 * @see https://www.gs1.org/services/how-calculate-check-digit-manually
 */
export function ean13CheckDigit(first12: string): number | null {
  if (!/^\d{12}$/.test(first12)) return null;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = Number(first12[i]);
    // Odd positions (1,3,5,..) weigh 3; even positions weigh 1.
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  return (10 - (sum % 10)) % 10;
}

/** Builds a fully valid 13-digit EAN-13 from any 12-digit prefix. */
export function createEAN13(prefix12: string): string | null {
  const check = ean13CheckDigit(prefix12);
  if (check === null) return null;
  return `${prefix12}${check}`;
}

/**
 * Generates a valid EAN-13 barcode from a random 12-digit prefix.
 * Used when onboarding a product without supplier-provided barcodes;
 * the caller can later replace it with the official code.
 */
export function generateEAN13(): string {
  let prefix = "";
  for (let i = 0; i < 12; i++) {
    prefix += Math.floor(Math.random() * 10);
  }
  const ean = createEAN13(prefix);
  return ean ?? generateEAN13();
}

/**
 * `true` when the string is a syntactically valid EAN-13, GTIN-13 or UPC-A.
 * Lighter (loose) check — used to accept scans quickly at the bay/POS.
 */
export function isValidBarcode(code: string): boolean {
  const cleaned = code.trim();
  if (!/^\d{8,14}$/.test(cleaned)) return false;
  // Full EAN-13 check when we have exactly 13 digits.
  if (cleaned.length === 13) return ean13CheckDigit(cleaned.slice(0, 12)) === Number(cleaned[12]);
  return true;
}

// -------------------------- Barcode input parsing --------------------------

export interface ScanResult {
  /** Raw string captured from the scanner. */
  raw: string;
  /** Trimmed value. */
  value: string;
  /** True when `value` looks like a valid barcode. */
  valid: boolean;
}

/**
 * Normalizes a barcode input (from keyboard-wedge scanners) into a clean
 * `ScanResult`. Real scanners often append carriage-return / line-feed and
 * sometimes a leading zero for EAN/UPC conversion — we strip both.
 */
export function parseBarcodeInput(input: string): ScanResult {
  const raw = String(input ?? "");
  // Strip control characters and surrounding whitespace.
  let value = raw.replace(/[\r\n\t]/g, "").trim();
  if (value.length > 1 && value.startsWith("0")) value = value.slice(1);
  return { raw, value, valid: isValidBarcode(value) };
}

/** Generates a human-friendly SKU, e.g. `APR-9F3K2M`. */
export function generateSKU(categoryLabel: string): string {
  const slug = (categoryLabel || "GEN")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 3)
    .padEnd(3, "X");
  const random = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${slug}-${random}`;
}

// ------------------------------- Numbers -----------------------------------

/** Rounds a number to `dp` decimal places without float artifacts. */
export function round(value: number, dp = 2): number {
  const factor = 10 ** dp;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/** Clamps a quantity to sensible bounds for stock mutations. */
export function clampQuantity(qty: number, max = 1_000_000): number {
  if (!Number.isFinite(qty)) return 0;
  return Math.min(Math.max(Math.round(qty), 0), max);
}

/** Picks the short category for grouping on charts. */
export function shortLabel(label: string, max = 10): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}