import { AlertTriangle, CheckCircle2, Lock } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../context/ThemeContext";
import { useI18n, type LanguageCode } from "../../i18n";
import { formatIndianDateTime, humanizeAuditAction } from "../../lib/utils";
import { Button, Card } from "../ui/Primitives";

export interface PolicyState {
  emergency_auto_approval: boolean;
  auto_approval_max_units: number;
  min_transfer_shelf_life_days: number;
  forecast_default_horizon: number;
  equity_priority_weight: number;
  safety_boundary: string;
}

export interface AuditEntry {
  id: string;
  username: string;
  role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  reason: string;
  created_at: string;
}

export function AdminSection({
  policy,
  confirmToggle,
  setConfirmToggle,
  toggleReason,
  setToggleReason,
  submitAutoApprovalToggle,
  users,
  audit,
}: {
  policy: PolicyState | null;
  confirmToggle: boolean | null;
  setConfirmToggle: (val: boolean | null) => void;
  toggleReason: string;
  setToggleReason: (val: string) => void;
  submitAutoApprovalToggle: () => void;
  users: Record<string, unknown>[];
  audit: AuditEntry[];
}) {
  const { hasPermission } = useAuth();
  const { t, lang } = useI18n();

  return (
    <div className="space-y-4">
      {policy && (
        <Card className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">{t.more.autoApprovalPolicy}</h3>
              <p className="text-xs text-[var(--text-secondary)]">{policy.safety_boundary}</p>
            </div>
            {hasPermission("admin:auto_approval") ? (
              <Button
                size="sm"
                variant={policy.emergency_auto_approval ? "danger" : "secondary"}
                onClick={() => setConfirmToggle(!policy.emergency_auto_approval)}
              >
                {policy.emergency_auto_approval ? t.more.turnOff : t.more.turnOn}
              </Button>
            ) : (
              <span className="text-xs text-[var(--text-secondary)]">
                <Lock className="mr-1 inline h-3.5 w-3.5" /> {t.more.networkAdminOnly}
              </span>
            )}
          </div>
          {confirmToggle !== null && (
            <div className="rounded-lg border border-[#D99A32] bg-[#D99A32]/10 p-3 space-y-2 text-xs">
              <p className="font-bold">
                <AlertTriangle className="mr-1 inline h-4 w-4 text-[#D99A32]" />
                {t.more.confirmTogglePrefix} {confirmToggle ? t.common.on : t.common.off}?
              </p>
              <input
                type="text"
                aria-label="Reason for auto-approval policy change"
                value={toggleReason}
                onChange={(e) => setToggleReason(e.target.value)}
                className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2 text-xs text-[var(--text-primary)]"
              />
              <div className="flex gap-2">
                <Button size="sm" variant="primary" onClick={submitAutoApprovalToggle}>
                  <CheckCircle2 className="h-3.5 w-3.5" /> {t.common.confirm}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setConfirmToggle(null)}>
                  {t.common.cancel}
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}
      {hasPermission("admin:users") && (
        <Card className="text-xs space-y-1.5">
          <h3 className="text-sm font-bold mb-2">{t.more.teamAccounts}</h3>
          {users.map((u) => (
            <div key={String(u.id)} className="flex justify-between border-b border-[var(--border-subtle)] py-1.5">
              <span>
                <strong>{String(u.full_name)}</strong> ({String(u.username)})
              </span>
              <span className="text-[var(--accent-text)]">{String(u.role_label)}</span>
            </div>
          ))}
        </Card>
      )}
      {hasPermission("audit:read") && (
        <Card className="overflow-x-auto text-xs">
          <h3 className="text-sm font-bold mb-2">{t.more.auditHistory}</h3>
          <table className="w-full text-left">
            <thead className="border-b border-[var(--border-subtle)] text-[var(--text-secondary)]">
              <tr>
                <th scope="col" className="py-2 pr-3">{t.inventory.colDate}</th>
                <th scope="col" className="py-2 pr-3">{t.more.userCol}</th>
                <th scope="col" className="py-2 pr-3">{t.more.actionCol}</th>
                <th scope="col" className="py-2">{t.more.reason}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {audit.slice(0, 20).map((ev) => (
                <tr key={ev.id}>
                  <td className="py-2 pr-3 whitespace-nowrap text-[var(--text-secondary)]">
                    {formatIndianDateTime(ev.created_at)}
                  </td>
                  <td className="py-2 pr-3">{ev.username}</td>
                  <td className="py-2 pr-3">{humanizeAuditAction(ev.action, lang)}</td>
                  <td className="py-2 text-[var(--text-secondary)]">{ev.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

export function SettingsSection({
  horizonDays,
  onChangeHorizon,
  policy,
  capInput,
  setCapInput,
  shelfInput,
  setShelfInput,
  saveAdminSettings,
}: {
  horizonDays: number;
  onChangeHorizon: (d: number) => void;
  policy: PolicyState | null;
  capInput: string;
  setCapInput: (val: string) => void;
  shelfInput: string;
  setShelfInput: (val: string) => void;
  saveAdminSettings: () => void;
}) {
  const { hasPermission } = useAuth();
  const { dark, toggleDark } = useTheme();
  const { lang, setLang, t } = useI18n();

  return (
    <Card className="space-y-4 text-xs">
      <h3 className="text-base font-bold text-[var(--text-primary)]">{t.more.settingsTitle}</h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="settings-language" className="block font-semibold mb-1">
            {t.more.languageLabel}
          </label>
          <select
            id="settings-language"
            aria-label="Language"
            value={lang}
            onChange={(e) => setLang(e.target.value as LanguageCode)}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2 text-[var(--text-primary)]"
          >
            <option value="en">English</option>
            <option value="hi">हिन्दी (Hindi)</option>
            <option value="te">తెలుగు (Telugu)</option>
          </select>
        </div>
        <div>
          <label className="block font-semibold mb-1">{t.more.appearanceLabel}</label>
          <Button size="sm" variant="outline" onClick={toggleDark}>
            {dark ? t.more.switchToLight : t.more.switchToDark}
          </Button>
        </div>
        <div>
          <label htmlFor="settings-horizon" className="block font-semibold mb-1">
            {t.more.forecastWindowLabel}
          </label>
          <select
            id="settings-horizon"
            aria-label={t.more.forecastWindowLabel}
            value={horizonDays}
            onChange={(e) => onChangeHorizon(Number(e.target.value))}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2 text-[var(--text-primary)]"
          >
            <option value={1}>{t.more.win24h}</option>
            <option value={3}>{t.more.win3d}</option>
            <option value={7}>{t.more.win7d}</option>
            <option value={10}>{t.more.win10d}</option>
          </select>
        </div>
      </div>

      {hasPermission("admin:settings") && policy && (
        <div className="border-t border-[var(--border-subtle)] pt-4 space-y-3">
          <p className="font-bold">{t.more.transferThresholds}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="settings-auto-cap" className="block mb-1">
                {t.more.autoApprovalCap}
              </label>
              <input
                id="settings-auto-cap"
                type="number"
                min="50"
                max="5000"
                value={capInput}
                onChange={(e) => setCapInput(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2 text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label htmlFor="settings-shelf-life" className="block mb-1">
                {t.more.minShelfLife}
              </label>
              <input
                id="settings-shelf-life"
                type="number"
                min="3"
                max="90"
                value={shelfInput}
                onChange={(e) => setShelfInput(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2 text-[var(--text-primary)]"
              />
            </div>
          </div>
          <Button size="sm" variant="secondary" onClick={saveAdminSettings}>
            {t.more.saveSettings}
          </Button>
        </div>
      )}
    </Card>
  );
}
