import React, { createContext, useContext, useEffect, useState } from "react";
import { en, type TranslationDict } from "./en";
import { hi } from "./hi";
import { te } from "./te";

export type LanguageCode = "en" | "hi" | "te";

const DICTIONARIES: Record<LanguageCode, TranslationDict> = { en, hi, te };

interface I18nContextValue {
  lang: LanguageCode;
  setLang: (lang: LanguageCode) => void;
  t: TranslationDict;
}

const I18nContext = createContext<I18nContextValue>({
  lang: "en",
  setLang: () => {},
  t: en,
});

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<LanguageCode>(() => {
    const saved = localStorage.getItem("medisync_ai_lang") as LanguageCode | null;
    return saved && saved in DICTIONARIES ? saved : "en";
  });

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = (next: LanguageCode) => {
    setLangState(next);
    localStorage.setItem("medisync_ai_lang", next);
  };

  return (
    <I18nContext.Provider value={{ lang, setLang, t: DICTIONARIES[lang] }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
