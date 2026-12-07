import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#f5fbff",
        sand: "#071019",
        signal: "#22c7b8",
        ember: "#fbbf24"
      }
    }
  },
  plugins: []
} satisfies Config;
