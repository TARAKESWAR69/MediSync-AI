import { useEffect, useRef, useState } from "react";
import { Bot, Maximize2, Minimize2, Send, Trash2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { en } from "../../i18n/en";
import { useAuth } from "../../context/AuthContext";
import { storageGet, storageRemove, storageSet } from "../../lib/storage";
import { apiPost } from "../../lib/api";
import { Button } from "../ui/Primitives";
import { MarkdownText } from "../ui/MarkdownText";

interface CopilotResponse {
  question: string;
  intent: string;
  horizon_days: number;
  answer: string;
  mode: string;
  citations: Record<string, unknown>[];
  suggested_prompts: string[];
  disclaimer: string;
}

interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  meta?: CopilotResponse;
}

const STORAGE_KEY = "medisync_ai_copilot_messages_v1";

function loadSavedMessages(key: string): ChatMessage[] {
  try {
    const raw = storageGet(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(-40).filter((m) =>
      m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string" &&
      (!m.meta || (typeof m.meta.intent === "string" && Array.isArray(m.meta.citations)))
    );
  } catch {
    return [];
  }
}

export function MediFlowCopilot({ horizonDays }: { horizonDays: number }) {
  const { user } = useAuth();
  const storageKey = STORAGE_KEY + ":" + (user?.username ?? "guest");
  return <Conversation key={storageKey} storageKey={storageKey} horizonDays={horizonDays} />;
}

function Conversation({ storageKey, horizonDays }: { storageKey: string; horizonDays: number }) {
  const { lang, t } = useI18n();
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadSavedMessages(storageKey));
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // Legacy shared history has no account identifier.
    storageRemove(STORAGE_KEY);
    if (messages.length) storageSet(storageKey, JSON.stringify(messages.slice(-40)));
    else storageRemove(storageKey);
  }, [messages, storageKey]);

  useEffect(() => {
    if (!isFullscreen) return;
    const trigger = panelRef.current?.querySelector<HTMLButtonElement>("button[aria-pressed]");
    inputRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        const controls = panelRef.current?.querySelectorAll<HTMLElement>("button:enabled, input:enabled");
        if (!controls?.length) return;
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
      if (e.key === "Escape") {
        setIsFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      trigger?.focus();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isFullscreen]);

  useEffect(() => {
    if (typeof messagesEndRef.current?.scrollIntoView === "function") {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, loading]);

  const ask = async (text: string, query = text) => {
    const trimmed = text.trim();
    if (!trimmed || loading) return;
    const recentHistory = messages.slice(-6).map((m) => ({ role: m.role, text: m.text.slice(0, 2000) }));
    setMessages((prev) => [...prev, { role: "user", text: trimmed }]);
    setQuestion("");
    setLoading(true);
    setError(null);
    try {
      const res = await apiPost<CopilotResponse>("/api/copilot/query", {
        question: query.trim(),
        horizon_days: horizonDays,
        history: recentHistory,
        language: lang,
      });
      setMessages((prev) => [...prev, { role: "assistant", text: res.answer, meta: res }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to query MediFlow Copilot.");
    } finally {
      setLoading(false);
    }
  };

  const clearHistory = () => {
    setMessages([]);
    setError(null);
  };

  return (
    <div
      ref={panelRef}
      data-testid="mediflow-copilot"
      role={isFullscreen ? "dialog" : undefined}
      aria-modal={isFullscreen ? true : undefined}
      aria-label={isFullscreen ? `${t.copilot.title} — ${t.copilot.fullScreen}` : undefined}
      className={
        isFullscreen
          ? "!mt-0 fixed inset-0 z-50 flex h-screen w-screen flex-col bg-[var(--bg-surface)] px-4 pb-4 pt-16 sm:px-6 sm:pb-6 sm:pt-20"
          : "rounded-2xl border border-[var(--border-subtle)] bg-white/95 shadow-[0_8px_24px_-12px_rgba(16,52,42,0.08)] dark:border-zinc-800/80 dark:bg-zinc-900/95 p-5"
      }
    >
      <div
        className={
          isFullscreen
            ? "mx-auto flex w-full max-w-5xl flex-1 min-h-0 flex-col gap-3"
            : "flex flex-col gap-3"
        }
      >
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
          <div className="flex items-center gap-2">
            <div className="rounded-lg bg-[#4A786F]/15 p-2 text-[var(--accent-text)] dark:bg-[#4A786F]/25">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[var(--text-primary)]">
                {t.copilot.title}
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                {t.copilot.subtitle}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {messages.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={clearHistory}
                disabled={loading}
                aria-label={t.copilot.clearLabel}
                title={t.copilot.clearLabel}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t.copilot.clearBtn}</span>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsFullscreen((prev) => !prev)}
              aria-label={isFullscreen ? t.copilot.exitFullScreen : t.copilot.fullScreen}
              aria-pressed={isFullscreen}
              title={isFullscreen ? `${t.copilot.exitFullScreen} (Esc)` : t.copilot.fullScreen}
            >
              {isFullscreen ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  <span>{t.copilot.exitFullScreen}</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span>{t.copilot.fullScreen}</span>
                </>
              )}
            </Button>
          </div>
        </div>

        {/* Suggested Starter Prompts */}
        <div className="flex shrink-0 flex-wrap gap-1.5">
          {t.copilot.prompts.map((p, index) => (
            <button
              key={p}
              onClick={() => ask(p, en.copilot.prompts[index])}
              disabled={loading}
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-page)] px-2.5 py-1 text-xs text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
            >
              {p}
            </button>
          ))}
        </div>

        {/* Conversation History */}
        <div
          role="log"
          aria-label={t.copilot.title}
          className={
            isFullscreen
              ? "flex-1 min-h-0 space-y-2.5 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-4"
              : "max-h-72 space-y-2.5 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-3"
          }
        >
          {messages.length === 0 && (
            <p className="text-xs text-[var(--text-secondary)]">
              {t.copilot.emptyState}
            </p>
          )}
          {messages.map((m, idx) => (
            <div
              key={idx}
              className={
                m.role === "user"
                  ? "ml-auto max-w-[85%] rounded-lg bg-[var(--accent-primary)] px-3 py-2 text-xs text-white"
                  : "mr-auto max-w-[95%] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-xs text-[var(--text-primary)]"
              }
            >
              {m.role === "user" ? (
                <pre className="whitespace-pre-wrap font-sans leading-relaxed">{m.text}</pre>
              ) : (
                <MarkdownText text={m.text} />
              )}
              {m.meta && (
                <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-1.5 text-[10px] text-[var(--text-secondary)]">
                  <span>{t.copilot.topicLabel}: {m.meta.intent.replace(/_/g, " ")}</span>
                  <span>· {t.copilot.verifiedLabel}: {m.meta.citations.length}</span>
                </div>
              )}
            </div>
          ))}
          {loading && <p className="text-xs text-[var(--accent-text)]">{t.copilot.querying}</p>}
          <div ref={messagesEndRef} />
        </div>

        {error && <p role="alert" className="shrink-0 text-xs text-[#DC4545]">{error}</p>}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(question);
          }}
          className="flex shrink-0 gap-2"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            ref={inputRef}
            maxLength={1000}
            aria-label={t.copilot.placeholder}
            placeholder={t.copilot.placeholder}
            className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
          />
          <Button type="submit" variant="secondary" disabled={loading || !question.trim()}>
            <Send className="h-4 w-4" /> {t.copilot.askBtn}
          </Button>
        </form>
      </div>
    </div>
  );
}
