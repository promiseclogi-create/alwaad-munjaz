import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import ar from './ar';
import en from './en';

const STORAGE_KEY = 'alwaad.lang'; // UI preference only, never business data
const initial = (localStorage.getItem(STORAGE_KEY) as 'ar' | 'en' | null) ?? 'ar';

export function applyDirection(lang: string) {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
}

void i18n.use(initReactI18next).init({
  resources: { ar: { translation: ar }, en: { translation: en } },
  lng: initial,
  fallbackLng: 'ar',
  interpolation: { escapeValue: false },
});
applyDirection(initial);
i18n.on('languageChanged', (lng) => {
  localStorage.setItem(STORAGE_KEY, lng);
  applyDirection(lng);
});

/** Picks the Arabic or English field of a bilingual record. */
export function localized<T extends { name_ar: string; name_en: string }>(row: T, lang: string) {
  return lang === 'ar' ? row.name_ar : row.name_en;
}

export default i18n;
