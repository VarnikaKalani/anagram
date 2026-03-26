import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./lib/**/*.{js,ts,jsx,tsx,mdx}"
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Helvetica Neue", "Arial", "Segoe UI", "sans-serif"],
        heading: ["Helvetica Neue", "Arial", "Segoe UI", "sans-serif"]
      },
      colors: {
        game: {
          bg: "#f5f5f5",
          panel: "#ffffff",
          line: "#d9d9d9",
          ink: "#111111",
          muted: "#666666",
          accent: "#222222"
        },
        brand: {
          50: "#eef2ff",
          100: "#e0e7ff",
          200: "#c7d2fe",
          400: "#818cf8",
          500: "#6366f1",
          600: "#4f46e5",
          700: "#4338ca"
        }
      },
      boxShadow: {
        soft: "0 1px 3px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.04)",
        tile: "0 2px 4px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)",
        "tile-hover": "0 4px 12px rgba(99,102,241,0.18), 0 2px 4px rgba(99,102,241,0.12)",
        glow: "0 0 0 3px rgba(99,102,241,0.15)"
      }
    }
  },
  plugins: []
};

export default config;
