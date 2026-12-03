// ---------------------------------------------------------------------------
// lib/permissions.ts
//
// The rights a person can be given, the presets behind each access level,
// and the helpers the UI uses to decide what to show.
//
// The same presets are mirrored in firestore.rules (`presetFor()`), which is
// what actually enforces them — the UI only hides what a person can't use.
// ---------------------------------------------------------------------------

import type { Permission, UserProfile, UserRole } from "./types";

export interface PermissionInfo {
  key: Permission;
  label: string;
  description: string;
}

/** Every grantable right, in the order the Settings screen lists them. */
export const PERMISSIONS: PermissionInfo[] = [
  { key: "view_dashboard", label: "Dashboard", description: "See stock value, sales and the live activity feed." },
  { key: "view_inventory", label: "View inventory", description: "See products, stock levels and each product's history." },
  { key: "manage_products", label: "Manage products", description: "Add, edit and delete products and prices." },
  { key: "adjust_stock", label: "Adjust stock", description: "Correct counts for losses, damage, returns and stock-takes." },
  { key: "sell", label: "Point of sale", description: "Ring up sales at the till." },
  { key: "receive_goods", label: "Receive deliveries", description: "Scan deliveries in against purchase orders." },
  { key: "manage_purchase_orders", label: "Purchase orders", description: "Create purchase orders and use reorder suggestions." },
  { key: "export_data", label: "Export data", description: "Download stock lists and history as CSV / Excel." },
];

export const ALL_PERMISSIONS: Permission[] = PERMISSIONS.map((p) => p.key);

/** Starting rights for each access level (admin always has everything). */
export const ROLE_PRESETS: Record<UserRole, Permission[]> = {
  admin: ALL_PERMISSIONS,
  store_picker: ["view_dashboard", "view_inventory", "sell"],
  receiving_bay: ["view_dashboard", "receive_goods"],
  custom: [],
};

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  admin: "Everything, including managing people in Settings.",
  store_picker: "Till work: sell and look up stock.",
  receiving_bay: "Stockroom work: receive deliveries.",
  custom: "Pick exactly which rights this person gets.",
};

/** The rights a profile actually has. Inactive people have none. */
export function effectivePermissions(profile: Pick<UserProfile, "role" | "permissions" | "active"> | null | undefined): Set<Permission> {
  if (!profile || !profile.active) return new Set();
  if (profile.role === "admin") return new Set(ALL_PERMISSIONS);
  const list = Array.isArray(profile.permissions) ? profile.permissions : ROLE_PRESETS[profile.role] ?? [];
  return new Set(list.filter((p): p is Permission => ALL_PERMISSIONS.includes(p as Permission)));
}

export function hasPermission(profile: Parameters<typeof effectivePermissions>[0], permission: Permission): boolean {
  return effectivePermissions(profile).has(permission);
}

export function isActiveAdmin(profile: Pick<UserProfile, "role" | "active"> | null | undefined): boolean {
  return !!profile && profile.active && profile.role === "admin";
}

/**
 * The access level whose preset matches a set of rights exactly, else
 * "custom". Used when an admin ticks individual rights.
 */
export function roleForPermissions(perms: Permission[]): Exclude<UserRole, "admin"> {
  const key = [...perms].sort().join(",");
  for (const role of ["store_picker", "receiving_bay"] as const) {
    if ([...ROLE_PRESETS[role]].sort().join(",") === key) return role;
  }
  return "custom";
}
