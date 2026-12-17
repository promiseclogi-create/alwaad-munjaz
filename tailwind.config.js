/** @type {import('tailwindcss').Config} */
// All colours come from CSS variables defined in src/styles/tokens.css,
// which are derived from the official Alwaad-Munjaz logo.
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: v('brand-50'), 100: v('brand-100'), 200: v('brand-200'), 300: v('brand-300'),
          400: v('brand-400'), 500: v('brand-500'), 600: v('brand-600'), 700: v('brand-700'),
          800: v('brand-800'), 900: v('brand-900'),
        },
        ink: { DEFAULT: v('ink'), 2: v('ink-2'), 3: v('ink-3') },
        surface: { DEFAULT: v('surface'), card: v('surface-card'), muted: v('surface-muted') },
        sidebar: { DEFAULT: v('sidebar'), hover: v('sidebar-hover'), text: v('sidebar-text'), muted: v('sidebar-muted') },
        line: { DEFAULT: v('line'), strong: v('line-strong') },
        success: { DEFAULT: v('success'), soft: v('success-soft') },
        warning: { DEFAULT: v('warning'), soft: v('warning-soft') },
        danger: { DEFAULT: v('danger'), soft: v('danger-soft') },
        info: { DEFAULT: v('info'), soft: v('info-soft') },
      },
      fontFamily: {
        sans: ['var(--font-sans)'],
      },
      borderRadius: { card: '0.75rem' },
      boxShadow: {
        card: '0 1px 2px rgb(29 29 27 / 0.04), 0 1px 3px rgb(29 29 27 / 0.06)',
        pop: '0 8px 24px rgb(29 29 27 / 0.12)',
      },
    },
  },
  plugins: [],
};
