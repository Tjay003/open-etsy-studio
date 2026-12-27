// Tailwind preset that maps the Listing Studio tokens (tokens.css) to utility classes.
module.exports = {
  darkMode: ["class", '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        bg: "var(--bg)",
        "bg-2": "var(--bg-2)",
        card: "rgb(var(--card-rgb) / <alpha-value>)",
        ink: "rgb(var(--ink-rgb) / <alpha-value>)",
        muted: "var(--muted)",
        line: "var(--line)",
        hair: "rgb(var(--hair-rgb) / <alpha-value>)",
        accent: {
          DEFAULT: "rgb(var(--accent-rgb) / <alpha-value>)",
          text: "var(--accent-text)",
          soft: "rgb(var(--accent-soft-rgb) / <alpha-value>)",
          on: "var(--on-accent)",
        },
        ok: { bg: "var(--ok-bg)", fg: "var(--ok-fg)" },
        warn: { bg: "var(--warn-bg)", fg: "var(--warn-fg)" },
        info: { bg: "var(--info-bg)", fg: "var(--info-fg)" },
        danger: { bg: "var(--danger-bg)", fg: "var(--danger-fg)" },
        live: "var(--live-dot)",
        terminal: {
          bg: "#18181B",
          fg: "#F7F3EC",
          ok: "#6EE7B7",
          live: "#34D399",
          err: "#FB7185",
        },
      },
      fontFamily: {
        display: ['"Space Grotesk"', "system-ui", "sans-serif"],
        sans: ['"Plus Jakarta Sans"', "system-ui", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "monospace"],
      },
      spacing: { 4.5: "1.125rem" },
      borderWidth: { DEFAULT: "2px", chip: "1.5px" },
      borderRadius: { card: "14px", control: "10px", sm: "8px" },
      boxShadow: {
        "hard-xs": "1px 1px 0 var(--shadow)",
        "hard-sm": "2px 2px 0 var(--shadow)",
        "hard-md": "3px 3px 0 var(--shadow)",
        "hard-lg": "5px 5px 0 var(--shadow)",
        "hard-accent": "3px 3px 0 var(--accent)",
      },
    },
  },
};
