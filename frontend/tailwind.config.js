/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        navy: "#3F6A62",
        teal: "#4A786F",
        aqua: "#5A8E84",
        ivory: "#F4F6F3",
        midnight: "#1E2E2A",
        slateText: "#5C6F68",
        emeraldCare: "#2E7D5B",
        amberWarn: "#C88A2E",
        crimsonAlert: "#D14343",
        borderSoft: "#DFE6DF",
      },
      fontFamily: {
        sans: ["Inter", "Noto Sans Devanagari", "Noto Sans Telugu", "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};
