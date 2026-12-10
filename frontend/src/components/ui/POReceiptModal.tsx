import { useRef, useState } from "react";
import { CheckCircle2, Download, FileText, Image as ImageIcon, PackageCheck, X } from "lucide-react";
import { Button } from "./Primitives";
import { cleanFacilityName, formatIndianDate, formatINR } from "../../lib/utils";

export interface POReceiptData {
  po_number: string;
  facility_id: string;
  facility_name: string;
  facility_city?: string;
  facility_state?: string;
  medicine_id: string;
  medicine_name: string;
  unit: string;
  quantity_ordered: number;
  unit_cost_inr: number;
  total_cost_inr: number;
  supplier_name: string;
  order_date: string;
  lead_time_days?: number;
  expected_delivery_date: string;
  status: string;
  reason?: string;
}

interface POReceiptModalProps {
  order: POReceiptData | null;
  onClose: () => void;
  title?: string;
  downloadPdfLabel?: string;
  downloadPngLabel?: string;
  closeLabel?: string;
}

async function renderReceiptImage(element: HTMLDivElement) {
  const { toPng } = await import("html-to-image");
  return toPng(element, { pixelRatio: 2, backgroundColor: "#ffffff", cacheBust: true });
}

function triggerDownload(href: string, filename: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function POReceiptModal({
  order,
  onClose,
  title = "Purchase Order Receipt",
  downloadPdfLabel = "Download PDF",
  downloadPngLabel = "Download Image (PNG)",
  closeLabel = "Close",
}: POReceiptModalProps) {
  const printableRef = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState<"pdf" | "png" | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  if (!order) return null;

  const qty = Math.max(1, Number(order.quantity_ordered) || 0);
  const unitRate =
    order.unit_cost_inr > 0 ? order.unit_cost_inr : Math.round((order.total_cost_inr / qty) * 100) / 100;
  const totalAmount = order.total_cost_inr > 0 ? order.total_cost_inr : Math.round(unitRate * qty * 100) / 100;
  const cleanFacility = cleanFacilityName(order.facility_name);
  const locationParts = [order.facility_city, order.facility_state].filter(Boolean).join(", ");
  const isDelivered = order.status === "received" || order.status === "delivered";
  const stampLabel = isDelivered ? "DELIVERED" : "ORDER PLACED";

  const handleDownloadPng = async () => {
    if (!printableRef.current) return;
    setExporting("png");
    setExportError(null);
    try {
      const dataUrl = await renderReceiptImage(printableRef.current);
      triggerDownload(dataUrl, `${order.po_number}_Receipt.png`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Could not export PNG receipt.");
    } finally {
      setExporting(null);
    }
  };

  const handleDownloadPdf = async () => {
    setExporting("pdf");
    setExportError(null);
    try {
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      let usedImage = false;
      if (printableRef.current) {
        try {
          const dataUrl = await renderReceiptImage(printableRef.current);
          const imgProps = doc.getImageProperties(dataUrl);
          const pageWidth = doc.internal.pageSize.getWidth();
          const margin = 12;
          const renderWidth = pageWidth - margin * 2;
          const renderHeight = (imgProps.height * renderWidth) / Math.max(imgProps.width, 1);
          doc.addImage(dataUrl, "PNG", margin, 14, renderWidth, renderHeight);
          usedImage = true;
        } catch {
          usedImage = false;
        }
      }

      if (!usedImage) {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(16);
        doc.text("MediSync AI - PURCHASE ORDER RECEIPT", 16, 22);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(10);
        doc.text(`PO Number: ${order.po_number}`, 16, 34);
        doc.text(`Order Date: ${formatIndianDate(order.order_date)}`, 16, 40);
        doc.text(`Expected Delivery Date: ${formatIndianDate(order.expected_delivery_date)}`, 16, 46);
        doc.text(`Status: ${stampLabel}`, 140, 34);

        doc.setFont("helvetica", "bold");
        doc.text("Ship-To Facility", 16, 60);
        doc.text("Vendor / Supplier", 110, 60);
        doc.setFont("helvetica", "normal");
        doc.text(cleanFacility, 16, 66);
        if (locationParts) doc.text(locationParts, 16, 72);
        doc.text(order.supplier_name, 110, 66);
        if (order.reason) doc.text(`Trigger: ${order.reason}`, 16, 84, { maxWidth: 176 });

        doc.setFont("helvetica", "bold");
        doc.text("Medicine Name", 16, 102);
        doc.text("Unit", 90, 102);
        doc.text("Qty", 118, 102);
        doc.text("Unit Rate", 142, 102);
        doc.text("Total Amount", 170, 102);
        doc.line(16, 105, 194, 105);

        doc.setFont("helvetica", "normal");
        doc.text(order.medicine_name, 16, 113, { maxWidth: 70 });
        doc.text(order.unit, 90, 113);
        doc.text(String(qty), 118, 113);
        doc.text(formatINR(unitRate, true), 142, 113);
        doc.text(formatINR(totalAmount, true), 170, 113);

        doc.setFontSize(9);
        doc.text(
          "System-Generated Digital Purchase Order • Verified by MediSync AI Inventory Engine",
          16,
          138
        );
      }

      doc.save(`${order.po_number}_Receipt.pdf`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Could not export PDF receipt.");
    } finally {
      setExporting(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`${title} ${order.po_number}`}
    >
      <div className="relative flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-bold text-[var(--text-primary)]">
              {title} · {order.po_number}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-page)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5">
          <div
            id="po-receipt-printable"
            ref={printableRef}
            className="rounded-xl border border-slate-200 bg-white p-6 text-slate-900 shadow-sm"
          >
            {/* Header */}
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-5">
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-800 text-xs font-extrabold tracking-wide text-white">
                    MS
                  </span>
                  <div>
                    <p className="text-sm font-bold text-slate-900">MediSync AI</p>
                    <p className="text-[11px] text-slate-500">Hospital Medicine Supply Chain Network</p>
                  </div>
                </div>
                <h3 className="mt-3 text-lg font-extrabold tracking-wide text-slate-900">
                  PURCHASE ORDER RECEIPT
                </h3>
              </div>

              <div className="space-y-1 text-right text-xs">
                <div>
                  <span className="text-slate-500">PO Number: </span>
                  <span className="font-mono font-bold text-slate-900">{order.po_number}</span>
                </div>
                <div>
                  <span className="text-slate-500">Order Date: </span>
                  <span className="font-semibold text-slate-800">{formatIndianDate(order.order_date)}</span>
                </div>
                <div>
                  <span className="text-slate-500">Expected Delivery Date: </span>
                  <span className="font-semibold text-emerald-800">
                    {formatIndianDate(order.expected_delivery_date)}
                  </span>
                </div>
              </div>
            </div>

            {/* Facility & Vendor Info */}
            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Ship-To Facility
                </p>
                <p className="mt-1 text-sm font-bold text-slate-900">{cleanFacility}</p>
                {locationParts && <p className="mt-0.5 text-xs text-slate-600">{locationParts}</p>}
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Vendor / Supplier
                </p>
                <p className="mt-1 text-sm font-bold text-slate-900">{order.supplier_name}</p>
                {typeof order.lead_time_days === "number" && order.lead_time_days > 0 && (
                  <p className="mt-0.5 text-xs text-slate-600">
                    Estimated Lead Time: {order.lead_time_days}-day delivery
                  </p>
                )}
              </div>
            </div>

            {order.reason && (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50/60 px-3.5 py-2.5 text-xs text-slate-700">
                <span className="font-semibold text-slate-900">Reorder Trigger Reason: </span>
                {order.reason}
              </div>
            )}

            {/* Itemized Breakdown Table */}
            <div className="mt-5 overflow-hidden rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-100 text-[11px] font-bold uppercase tracking-wide text-slate-600">
                  <tr>
                    <th className="px-3.5 py-2.5">Medicine Name</th>
                    <th className="px-3.5 py-2.5">Unit</th>
                    <th className="px-3.5 py-2.5 text-right">Quantity</th>
                    <th className="px-3.5 py-2.5 text-right">Unit Rate</th>
                    <th className="px-3.5 py-2.5 text-right">Total Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <tr>
                    <td className="px-3.5 py-3 font-semibold text-slate-900">{order.medicine_name}</td>
                    <td className="px-3.5 py-3 text-slate-600">{order.unit}</td>
                    <td className="px-3.5 py-3 text-right font-semibold text-slate-900">
                      {qty.toLocaleString("en-IN")}
                    </td>
                    <td className="px-3.5 py-3 text-right text-slate-700">{formatINR(unitRate, true)}</td>
                    <td className="px-3.5 py-3 text-right font-bold text-slate-900">
                      {formatINR(totalAmount, true)}
                    </td>
                  </tr>
                </tbody>
                <tfoot className="border-t border-slate-200 bg-slate-50">
                  <tr>
                    <td colSpan={4} className="px-3.5 py-2.5 text-right text-xs font-semibold text-slate-600">
                      Total Purchase Order Amount
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-sm font-extrabold text-emerald-800">
                      {formatINR(totalAmount, true)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Footer & Stamp */}
            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-dashed border-slate-300 pt-4">
              <p className="text-[11px] font-medium text-slate-500">
                System-Generated Digital Purchase Order • Verified by MediSync AI Inventory Engine
              </p>
              <div
                className={
                  isDelivered
                    ? "inline-flex items-center gap-1.5 rounded-md border-2 border-emerald-700 bg-emerald-50 px-3 py-1 text-xs font-extrabold tracking-widest text-emerald-800"
                    : "inline-flex items-center gap-1.5 rounded-md border-2 border-blue-700 bg-blue-50 px-3 py-1 text-xs font-extrabold tracking-widest text-blue-800"
                }
              >
                {isDelivered ? <PackageCheck className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                {stampLabel}
              </div>
            </div>
          </div>

          {exportError && (
            <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{exportError}</p>
          )}
        </div>

        {/* Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-page)] px-5 py-3.5">
          <Button size="sm" variant="outline" onClick={onClose}>
            {closeLabel}
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={handleDownloadPng}
              disabled={exporting !== null}
            >
              <ImageIcon className="h-3.5 w-3.5" />
              {exporting === "png" ? "Exporting PNG..." : downloadPngLabel}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={handleDownloadPdf}
              disabled={exporting !== null}
            >
              <Download className="h-3.5 w-3.5" />
              {exporting === "pdf" ? "Exporting PDF..." : downloadPdfLabel}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
