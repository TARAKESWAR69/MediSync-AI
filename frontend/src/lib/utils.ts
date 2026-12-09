export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

/**
 * Single centralized Indian Rupee (INR) formatter across MediSync AI.
 */
export function formatINR(amount: number, showDecimals = false): string {
  const value = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  }).format(value);
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat("en-IN").format(Math.round(n));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Indian standard date format: DD MMM YYYY (e.g. 06 Dec 2026)
 */
export function formatIndianDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    const clean = iso.length === 10 ? `${iso}T00:00:00` : iso;
    const d = new Date(clean);
    if (Number.isNaN(d.getTime())) return iso;
    const day = String(d.getDate()).padStart(2, "0");
    const mon = MONTHS[d.getMonth()];
    const yr = d.getFullYear();
    return `${day} ${mon} ${yr}`;
  } catch {
    return iso;
  }
}

export function formatIndianDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const datePart = formatIndianDate(iso);
    const timePart = d.toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
    return `${datePart}, ${timePart}`;
  } catch {
    return iso;
  }
}

export function formatShelfLife(days: number | null | undefined, lang: "en" | "hi" | "te" = "en"): string {
  if (lang === "hi") {
    if (days === null || days === undefined) return "कोई समाप्ति तिथि दर्ज नहीं";
    if (days < 0) return `${Math.abs(days)} दिन पहले समाप्त`;
    if (days === 0) return "आज समाप्त हो रहा है";
    return `${days} दिन में समाप्त`;
  }
  if (lang === "te") {
    if (days === null || days === undefined) return "గడువు తేదీ నమోదు కాలేదు";
    if (days < 0) return `${Math.abs(days)} రోజుల క్రితం గడువు ముగిసింది`;
    if (days === 0) return "ఈ రోజు గడువు ముగుస్తుంది";
    return `${days} రోజుల్లో గడువు ముగుస్తుంది`;
  }
  if (days === null || days === undefined) return "No expiry recorded";
  if (days < 0) return `Expired ${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ago`;
  if (days === 0) return "Expires today";
  if (days === 1) return "Expires in 1 day";
  return `Expires in ${days} days`;
}

export function formatQty(qty: number, unit: string): string {
  const rounded = Math.round(qty);
  return `${formatNumber(rounded)} ${unit}`;
}

export function getLocalGreeting(now: Date = new Date()): "Good morning" | "Good afternoon" | "Good evening" {
  const hr = now.getHours();
  if (hr >= 5 && hr < 12) return "Good morning";
  if (hr >= 12 && hr < 17) return "Good afternoon";
  return "Good evening";
}

export function humanizeAuditAction(action: string, lang: "en" | "hi" | "te" = "en"): string {
  const mapEn: Record<string, string> = {
    SIMULATED_TRANSFER_COMPLETED: "Transfer completed",
    PROPOSAL_APPROVED: "Transfer approved",
    PROPOSAL_REJECTED: "Transfer declined",
    PROPOSAL_AUTO_APPROVED: "Transfer auto-approved",
    REDISTRIBUTION_OPTIMIZATION_RUN: "Transfer opportunities updated",
    SIMULATED_PO_CREATED: "Procurement recommendation ordered",
    INVENTORY_RECEIPT: "Inventory stock received",
    INVENTORY_ADJUSTMENT: "Inventory updated",
    INVENTORY_CONSUMPTION: "Inventory dispensed",
    DATA_QUALITY_RESOLVED: "Inventory record verified",
    EMERGENCY_AUTO_APPROVAL_POLICY_CHANGED: "Auto-approval policy updated",
    DEMO_DEMAND_SPIKE_TRIGGERED: "Shortage alert generated",
    DEMO_STARTED: "Guided demonstration started",
    DEMO_RESET: "Baseline data restored",
    WHAT_IF_SIMULATION_RUN: "Scenario simulation checked",
    USER_LOGIN: "Team member signed in",
    INSTANT_DEMO_LOGIN: "Demo session started",
    ALERT_ACKNOWLEDGED: "Alert acknowledged",
    ALERT_RESOLVED: "Alert resolved",
  };
  const mapHi: Record<string, string> = {
    SIMULATED_TRANSFER_COMPLETED: "स्थानांतरण पूर्ण हुआ",
    PROPOSAL_APPROVED: "स्थानांतरण स्वीकृत हुआ",
    PROPOSAL_REJECTED: "स्थानांतरण अस्वीकृत हुआ",
    PROPOSAL_AUTO_APPROVED: "स्थानांतरण स्वतः स्वीकृत हुआ",
    REDISTRIBUTION_OPTIMIZATION_RUN: "स्थानांतरण अवसर अपडेट हुए",
    SIMULATED_PO_CREATED: "खरीद अनुशंसा ऑर्डर की गई",
    INVENTORY_RECEIPT: "इन्वेंट्री स्टॉक प्राप्त हुआ",
    INVENTORY_ADJUSTMENT: "इन्वेंट्री अपडेट की गई",
    INVENTORY_CONSUMPTION: "इन्वेंट्री वितरित की गई",
    DATA_QUALITY_RESOLVED: "इन्वेंट्री रिकॉर्ड सत्यापित हुआ",
    EMERGENCY_AUTO_APPROVAL_POLICY_CHANGED: "ऑटो-अनुमोदन नीति अपडेट हुई",
    DEMO_DEMAND_SPIKE_TRIGGERED: "कमी अलर्ट उत्पन्न हुआ",
    DEMO_STARTED: "गाइडेड डेमो शुरू हुआ",
    DEMO_RESET: "बेसलाइन डेटा बहाल हुआ",
    WHAT_IF_SIMULATION_RUN: "परिदृश्य सिमुलेशन जाँचा गया",
    USER_LOGIN: "टीम सदस्य ने साइन इन किया",
    INSTANT_DEMO_LOGIN: "डेमो सत्र शुरू हुआ",
    ALERT_ACKNOWLEDGED: "अलर्ट स्वीकार किया गया",
    ALERT_RESOLVED: "अलर्ट सुलझाया गया",
  };
  const mapTe: Record<string, string> = {
    SIMULATED_TRANSFER_COMPLETED: "బదిలీ పూర్తయింది",
    PROPOSAL_APPROVED: "బదిలీ ఆమోదించబడింది",
    PROPOSAL_REJECTED: "బదిలీ తిరస్కరించబడింది",
    PROPOSAL_AUTO_APPROVED: "బదిలీ ఆటో-ఆమోదించబడింది",
    REDISTRIBUTION_OPTIMIZATION_RUN: "బదిలీ అవకాశాలు నవీకరించబడ్డాయి",
    SIMULATED_PO_CREATED: "కొనుగోలు సిఫార్సు ఆర్డర్ చేయబడింది",
    INVENTORY_RECEIPT: "నిల్వ స్వీకరించబడింది",
    INVENTORY_ADJUSTMENT: "నిల్వ నవీకరించబడింది",
    INVENTORY_CONSUMPTION: "నిల్వ పంపిణీ చేయబడింది",
    DATA_QUALITY_RESOLVED: "నిల్వ రికార్డు ధృవీకరించబడింది",
    EMERGENCY_AUTO_APPROVAL_POLICY_CHANGED: "ఆటో-ఆమోదం విధానం నవీకరించబడింది",
    DEMO_DEMAND_SPIKE_TRIGGERED: "కొరత హెచ్చరిక రూపొందించబడింది",
    DEMO_STARTED: "డెమో ప్రారంభమైంది",
    DEMO_RESET: "బేస్‌లైన్ డేటా పునరుద్ధరించబడింది",
    WHAT_IF_SIMULATION_RUN: "దృశ్య సిమ్యులేషన్ తనిఖీ చేయబడింది",
    USER_LOGIN: "జట్టు సభ్యుడు సైన్ ఇన్ అయ్యారు",
    INSTANT_DEMO_LOGIN: "డెమో సెషన్ ప్రారంభమైంది",
    ALERT_ACKNOWLEDGED: "హెచ్చరిక గుర్తించబడింది",
    ALERT_RESOLVED: "హెచ్చరిక పరిష్కరించబడింది",
  };
  const chosen = lang === "hi" ? mapHi : lang === "te" ? mapTe : mapEn;
  return chosen[action] || mapEn[action] || action.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

export function cleanFacilityName(name: string): string {
  return name.replace(" (Synthetic)", "");
}

/**
 * Format facility display label without repeating the city name when already present.
 */
export function formatFacilityLabel(name: string, city?: string | null): string {
  const cleaned = cleanFacilityName(name).trim();
  const c = (city || "").trim();
  if (!c) return cleaned;
  if (cleaned.toLowerCase().includes(c.toLowerCase())) {
    return cleaned;
  }
  return `${cleaned} · ${c}`;
}

/**
 * Extract readable first name while skipping clinical honorifics like "Dr.".
 */
export function formatUserFirstName(fullName?: string | null): string {
  const parts = (fullName || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  const honorifics = new Set(["dr.", "dr", "mr.", "mr", "ms.", "ms", "mrs.", "mrs", "prof.", "prof"]);
  if (honorifics.has(parts[0].toLowerCase()) && parts.length > 1) {
    return parts[1];
  }
  return parts[0];
}
