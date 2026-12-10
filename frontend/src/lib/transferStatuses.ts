export const DELIVERABLE_TRANSFER_STATUSES: ReadonlySet<string> = new Set([
  "approved",
  "auto_approved",
  "in_transit",
]);

export const ACTIVE_TRANSFER_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  ...DELIVERABLE_TRANSFER_STATUSES,
]);
