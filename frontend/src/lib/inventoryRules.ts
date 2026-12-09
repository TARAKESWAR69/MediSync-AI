/**
 * Single source of truth for MediSync AI reserve thresholds, stock tiers,
 * and transfer safety evaluations across Inventory, Transfers, and Alerts.
 */

export type StockStatusTier = "CRITICAL" | "LOW" | "MODERATE" | "HIGH";

export interface TransferSafetyEvaluation {
  isSafe: boolean;
  postTransferStock: number;
  minReserve: number;
  beforeStatus: StockStatusTier;
  afterStatus: StockStatusTier;
}

export function calculateMinReserve(dailyUsageRate: number, safetyBufferDays: number): number {
  if (!Number.isFinite(dailyUsageRate) || !Number.isFinite(safetyBufferDays)) {
    return 0;
  }
  const usage = Math.max(0, dailyUsageRate);
  const bufferDays = Math.max(0, safetyBufferDays);
  return Math.ceil(usage * bufferDays);
}

export function getStockStatus(currentStock: number, minReserve: number): StockStatusTier {
  const stock = Number.isFinite(currentStock) ? currentStock : 0;
  const reserve = Number.isFinite(minReserve) ? Math.max(0, minReserve) : 0;

  if (reserve <= 0) {
    return stock <= 0 ? "CRITICAL" : "HIGH";
  }
  if (stock <= reserve * 0.75) {
    return "CRITICAL";
  }
  if (stock <= reserve) {
    return "LOW";
  }
  if (stock <= reserve * 2.0) {
    return "MODERATE";
  }
  return "HIGH";
}

export function evaluateTransferSafety(
  senderStock: number,
  transferQty: number,
  senderMinReserve: number
): TransferSafetyEvaluation {
  const safeSenderStock = Number.isFinite(senderStock) ? Math.max(0, senderStock) : 0;
  const safeQty = Number.isFinite(transferQty) ? Math.max(0, transferQty) : 0;
  const minReserve = Number.isFinite(senderMinReserve) ? Math.max(0, Math.ceil(senderMinReserve)) : 0;
  const postTransferStock = Math.max(0, safeSenderStock - safeQty);

  return {
    isSafe: postTransferStock >= minReserve,
    postTransferStock,
    minReserve,
    beforeStatus: getStockStatus(safeSenderStock, minReserve),
    afterStatus: getStockStatus(postTransferStock, minReserve),
  };
}
