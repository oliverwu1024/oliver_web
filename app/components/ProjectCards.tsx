"use client";

import { useState } from "react";

interface Project {
  tag: string;
  title: string;
  description: string;
  details: string;
  techs: string[];
  status: string;
  gradient: string;
  icon: React.ReactNode;
  link?: string;
  github?: string;
}

const projects: Project[] = [
  {
    tag: "Full Stack",
    title: "Portfolio Dashboard",
    description:
      "The dashboard I built to run my own investments: stocks, crypto and cash in one place, with dip scores, AI briefs and buying. The demo is the real app on made-up data.",
    details:
      "React screens in front of a Rust (Axum) server that reads a Schwab account, crypto wallets and DeFi positions. It scores how far each asset has dipped, measures risk, writes market briefs with Claude, sends Telegram alerts and places buy orders after a separate review step. I moved the back end from TypeScript to Rust one piece at a time, with tests that make both give the same answers. Saved data is encrypted with AES-256-GCM before it is stored.",
    techs: ["Rust / Axum", "React", "TypeScript", "Claude API"],
    status: "Done / Updating",
    link: "/demo",
    github: "https://github.com/oliverwu1024/oliver_web/tree/main/desk",
    gradient: "from-purple-500/20 via-violet-500/20 to-amber-500/20",
    icon: (
      <svg viewBox="0 0 80 80" fill="none" className="w-full h-full">
        {/* Window */}
        <rect x="8" y="12" width="64" height="56" rx="5" fill="rgba(167,139,250,0.08)" stroke="rgba(167,139,250,0.45)" strokeWidth="1.5" />
        {/* Holdings */}
        <line x1="26" y1="12" x2="26" y2="68" stroke="rgba(167,139,250,0.3)" strokeWidth="1" />
        {[22, 30, 38, 46, 54].map((y) => <rect key={y} x="13" y={y} width={y % 4 ? 9 : 7} height="2" rx="1" fill="rgba(167,139,250,0.45)" />)}
        {/* Net worth */}
        <rect x="31" y="19" width="20" height="4" rx="1.5" fill="rgba(196,168,255,0.75)" />
        <path d="M31 50 L38 44 L44 47 L51 37 L58 40 L67 29" stroke="rgba(196,168,255,0.9)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {/* Buying level */}
        <line x1="31" y1="54" x2="67" y2="54" stroke="rgba(224,185,108,0.8)" strokeWidth="1.5" strokeDasharray="3 2.5" />
        {/* Split */}
        <rect x="31" y="60" width="20" height="3" fill="rgba(63,127,209,0.8)" />
        <rect x="52" y="60" width="9" height="3" fill="rgba(194,124,30,0.8)" />
        <rect x="62" y="60" width="5" height="3" fill="rgba(31,160,139,0.8)" />
      </svg>
    ),
  },
  {
    tag: "E-Commerce",
    title: "ElectroMarket",
    description:
      "Peer-to-peer marketplace for buying and selling second-hand electronics across Australia — funds settle directly to each seller's own payment account.",
    details:
      "A full-stack marketplace where individuals and small businesses list used electronics — phones, laptops, consoles, cameras, audio. Buyers browse with full-text search and rich filters; sellers connect Stripe, Square, or PayPal so money flows direct (the platform never custodies funds). Built on Next.js 16 + Express 5 + Prisma + PostgreSQL, with a BullMQ worker draining a transactional outbox to keep Square Catalog in sync, AES-256-GCM encryption for OAuth tokens at rest, Redis-backed rate limiting, and tsvector full-text search.",
    techs: ["Next.js", "Express", "PostgreSQL", "Stripe / Square / PayPal"],
    status: "Done / Updating",
    link: "https://electromarket-app.com/",
    github: "https://github.com/oliverwu1024/e-commerce_app",
    gradient: "from-amber-500/20 via-yellow-500/20 to-orange-500/20",
    icon: (
      <svg viewBox="0 0 80 80" fill="none" className="w-full h-full">
        {/* Cart body */}
        <path d="M18 28 L12 18" stroke="rgba(251,191,36,0.6)" strokeWidth="2.5" strokeLinecap="round" />
        <path d="M18 28 L24 52 L62 52 L68 32 L22 32" stroke="rgba(251,191,36,0.6)" strokeWidth="2" strokeLinejoin="round" fill="rgba(251,191,36,0.08)" />
        {/* Items in cart */}
        <rect x="30" y="36" width="10" height="12" rx="2" fill="rgba(251,191,36,0.3)" />
        <rect x="44" y="36" width="10" height="12" rx="2" fill="rgba(251,191,36,0.25)" />
        <rect x="37" y="34" width="10" height="14" rx="2" fill="rgba(251,191,36,0.2)" />
        {/* Wheels */}
        <circle cx="30" cy="58" r="4" fill="rgba(251,191,36,0.15)" stroke="rgba(251,191,36,0.5)" strokeWidth="1.5" />
        <circle cx="56" cy="58" r="4" fill="rgba(251,191,36,0.15)" stroke="rgba(251,191,36,0.5)" strokeWidth="1.5" />
        {/* Price tag */}
        <circle cx="62" cy="22" r="8" fill="rgba(251,191,36,0.15)" stroke="rgba(251,191,36,0.5)" strokeWidth="1" />
        <text x="59" y="25" fontFamily="monospace" fontSize="9" fill="rgba(251,191,36,0.7)">$</text>
      </svg>
    ),
  },
  {
    tag: "Mobile",
    title: "Ultiq — Your Ultimate Productivity Companion",
    description:
      "Full-stack productivity tracker — Android app, Rust API, and WebAssembly analytics dashboard, fully deployed on AWS.",
    details:
      "A Kotlin + Jetpack Compose Android client paired with an Axum/Rust backend, PostgreSQL on RDS, and a Leptos/WASM analytics dashboard. Tracks sleep with phone-pickup detection, runs pomodoro focus sessions, manages calendar events and daily checklists, and surfaces weekly reflections. Security-hardened with SQLCipher-encrypted Room storage, Argon2id passwords, JWT revocation via token_version, and SSE for realtime cross-device sync. Deployed via GitHub Actions OIDC to ECS Fargate, S3 + CloudFront, and ECR.",
    techs: ["Kotlin", "Rust", "Leptos / WASM", "AWS"],
    status: "Done / Updating",
    link: "https://ultiqapp.com/",
    github: "https://github.com/oliverwu1024/ultimate-productivity-app",
    gradient: "from-sky-500/20 via-blue-500/20 to-indigo-500/20",
    icon: (
      <svg viewBox="0 0 80 80" fill="none" className="w-full h-full">
        {/* Phone body */}
        <rect x="22" y="8" width="36" height="64" rx="6" fill="rgba(56,189,248,0.08)" stroke="rgba(56,189,248,0.5)" strokeWidth="1.5" />
        {/* Notch */}
        <rect x="36" y="10" width="8" height="2" rx="1" fill="rgba(56,189,248,0.4)" />
        {/* Timer ring background */}
        <circle cx="40" cy="28" r="9" stroke="rgba(56,189,248,0.2)" strokeWidth="2" fill="none" />
        {/* Timer progress arc */}
        <path d="M 40 19 A 9 9 0 1 1 31 28" stroke="rgba(129,140,248,0.85)" strokeWidth="2" fill="none" strokeLinecap="round" />
        {/* Center dot */}
        <circle cx="40" cy="28" r="2.5" fill="rgba(129,140,248,0.7)" />
        {/* Stat bars */}
        <rect x="28" y="44" width="24" height="2" rx="1" fill="rgba(56,189,248,0.45)" />
        <rect x="28" y="48" width="16" height="2" rx="1" fill="rgba(56,189,248,0.3)" />
        {/* Checked todo item */}
        <circle cx="30" cy="57" r="2" fill="rgba(129,140,248,0.6)" />
        <path d="M 28.8 57 L 29.7 57.9 L 31.2 56.3" stroke="rgba(255,255,255,0.95)" strokeWidth="0.9" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="34" y="56" width="18" height="1.8" rx="0.5" fill="rgba(56,189,248,0.4)" />
        {/* Unchecked todo item */}
        <circle cx="30" cy="63" r="2" stroke="rgba(129,140,248,0.5)" strokeWidth="0.9" fill="none" />
        <rect x="34" y="62" width="14" height="1.8" rx="0.5" fill="rgba(56,189,248,0.3)" />
        {/* Home indicator */}
        <rect x="35" y="68" width="10" height="1.5" rx="0.75" fill="rgba(56,189,248,0.4)" />
      </svg>
    ),
  },
  {
    tag: "Research Paper",
    title: "GRAIN: The Price of Generality in Time Series Foundation Models",
    description:
      "A specialist prior-data fitted network for yearly forecasting that beats generalist time series foundation models on the yearly part of GIFT-Eval.",
    details:
      "Co-authored with Xueying Long, Angus Dempster, Daniel F. Schmidt and Christoph Bergmeir (arXiv, Dec 2026). Foundation models are trained as generalists, so they can do worse on a narrow domain than a model built for it. The paper treats pretraining as Bayes-risk minimisation under the prior set by the training data, and calls the extra error on a target domain the \u201cprice of generality\u201d. Yearly series are a clear case: they matter, but they are short and rare in pretraining data. GRAIN is a prior-data fitted network trained on series simulated from a prior estimated from real yearly data. On the yearly subset of GIFT-Eval it beats generalist foundation models and statistical baselines, with no data leakage.",
    techs: ["Python", "PyTorch", "Bayesian ML", "PFNs"],
    status: "Preprint",
    link: "https://arxiv.org/abs/2612.05032",
    gradient: "from-teal-500/20 via-cyan-500/20 to-blue-500/20",
    icon: (
      <svg viewBox="0 0 80 80" fill="none" className="w-full h-full">
        {/* Paper */}
        <rect x="14" y="8" width="52" height="64" rx="4" fill="rgba(34,211,238,0.06)" stroke="rgba(34,211,238,0.4)" strokeWidth="1.5" />
        <rect x="20" y="14" width="28" height="3" rx="1" fill="rgba(34,211,238,0.55)" />
        <rect x="20" y="20" width="40" height="2" rx="1" fill="rgba(34,211,238,0.25)" />
        <rect x="20" y="25" width="34" height="2" rx="1" fill="rgba(34,211,238,0.25)" />
        {/* Short yearly history */}
        {[[22, 52], [28, 49], [34, 50], [40, 45]].map(([x, y]) => <circle key={x} cx={x} cy={y} r="1.8" fill="rgba(34,211,238,0.8)" />)}
        <path d="M22 52 L28 49 L34 50 L40 45" stroke="rgba(34,211,238,0.6)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        {/* Forecast with interval */}
        <path d="M40 45 L48 37 L56 33 L60 31 L60 47 L56 46 L48 46 Z" fill="rgba(96,165,250,0.15)" />
        <path d="M40 45 L48 41.5 L56 39.5 L60 39" stroke="rgba(96,165,250,0.9)" strokeWidth="1.5" strokeDasharray="3 2" strokeLinecap="round" />
        <line x1="20" y1="60" x2="60" y2="60" stroke="rgba(255,255,255,0.15)" strokeWidth="1" />
      </svg>
    ),
  },
  {
    tag: "Web Dev",
    title: "Personal Website (v2)",
    description:
      "The site you\u2019re looking at right now — a dark-themed, animated portfolio built with Next.js and Tailwind CSS.",
    details:
      "Features a custom SVG plane landing animation, particle backgrounds, terminal-style skills section, interactive project cards, and a contact form. Built with Next.js 16, React 19, TypeScript, and Tailwind CSS v4. Deployed on Vercel.",
    techs: ["Next.js", "React", "TypeScript", "Tailwind CSS"],
    status: "Done / Updating",
    link: "https://oliverwu1024.dev/",
    github: "https://github.com/oliverwu1024/oliver_web",
    gradient: "from-violet-500/20 via-fuchsia-500/20 to-purple-500/20",
    icon: (
      <svg viewBox="0 0 80 80" fill="none" className="w-full h-full">
        {/* Monitor */}
        <rect x="10" y="10" width="60" height="44" rx="5" fill="rgba(139,92,246,0.08)" stroke="rgba(139,92,246,0.4)" strokeWidth="1.5" />
        {/* Screen glow */}
        <rect x="14" y="14" width="52" height="36" rx="3" fill="rgba(139,92,246,0.06)" />
        {/* Code on screen */}
        <rect x="18" y="20" width="20" height="2.5" rx="1" fill="rgba(139,92,246,0.5)" />
        <rect x="18" y="26" width="32" height="2" rx="1" fill="rgba(167,139,250,0.3)" />
        <rect x="18" y="31" width="26" height="2" rx="1" fill="rgba(167,139,250,0.25)" />
        <rect x="18" y="36" width="36" height="2" rx="1" fill="rgba(139,92,246,0.2)" />
        <rect x="18" y="41" width="18" height="2" rx="1" fill="rgba(167,139,250,0.3)" />
        {/* Stand */}
        <rect x="34" y="54" width="12" height="6" fill="rgba(139,92,246,0.2)" />
        <rect x="28" y="60" width="24" height="3" rx="1.5" fill="rgba(139,92,246,0.25)" />
        {/* Cursor */}
        <rect x="44" y="20" width="2" height="5" fill="rgba(167,139,250,0.7)" className="animate-pulse" />
      </svg>
    ),
  },
  {
    tag: "Data Viz",
    title: "Immigration & Economics Dashboard",
    description:
      "Interactive R Shiny dashboard exploring immigration patterns and economic indicators between Australia and the USA.",
    details:
      "Built with a Martini Glass narrative structure across 7 sections — animated bar races, scatterplots, radar charts, bubble charts, and correlation heatmaps. Investigates the AUSFTA's influence on bilateral migration, trade volume correlations, and differential economic impacts on populations in both countries.",
    techs: ["R", "Shiny", "ggplot2", "Plotly"],
    status: "Completed",
    link: "https://oliverwu1024.shinyapps.io/che-yu_wu_31977251_code/",
    github: "https://github.com/oliverwu1024/shiny_dashboard",
    gradient: "from-emerald-500/20 via-teal-500/20 to-cyan-500/20",
    icon: (
      <svg viewBox="0 0 80 80" fill="none" className="w-full h-full">
        {/* Bar chart */}
        <rect x="8" y="45" width="10" height="25" rx="2" fill="rgba(52,211,153,0.5)" />
        <rect x="22" y="30" width="10" height="40" rx="2" fill="rgba(52,211,153,0.6)" />
        <rect x="36" y="20" width="10" height="50" rx="2" fill="rgba(52,211,153,0.7)" />
        <rect x="50" y="35" width="10" height="35" rx="2" fill="rgba(52,211,153,0.6)" />
        <rect x="64" y="25" width="10" height="45" rx="2" fill="rgba(52,211,153,0.5)" />
        {/* Trend line */}
        <path d="M13 42 L27 28 L41 18 L55 32 L69 22" stroke="rgba(167,139,250,0.7)" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        {/* Dots on trend */}
        <circle cx="13" cy="42" r="2.5" fill="rgba(167,139,250,0.8)" />
        <circle cx="27" cy="28" r="2.5" fill="rgba(167,139,250,0.8)" />
        <circle cx="41" cy="18" r="2.5" fill="rgba(167,139,250,0.8)" />
        <circle cx="55" cy="32" r="2.5" fill="rgba(167,139,250,0.8)" />
        <circle cx="69" cy="22" r="2.5" fill="rgba(167,139,250,0.8)" />
        {/* Baseline */}
        <line x1="5" y1="72" x2="78" y2="72" stroke="rgba(255,255,255,0.15)" strokeWidth="1" />
      </svg>
    ),
  },
  {
    tag: "Research",
    title: "Master Thesis",
    description:
      "Combining Full Bayesian Inference with Prior-Fitted Networks for zero-shot time series forecasting.",
    details:
      "Investigated whether the Local and Global Trend (LGT) Bayesian exponential smoothing model can serve as a foundation for training Prior-Fitted Networks. Fitted LGT models to M3 competition datasets, generated synthetic time series, and trained a ForecastPFN transformer — evaluated against AutoETS, AutoARIMA, and Seasonal Naive baselines using MASE and sMAPE metrics.",
    techs: ["Python", "PyTorch", "Bayesian ML", "HPC"],
    status: "Completed",
    github: "https://github.com/oliverwu1024/my_master_thesis",
    gradient: "from-indigo-500/20 via-purple-500/20 to-blue-500/20",
    icon: (
      <svg viewBox="0 0 80 80" fill="none" className="w-full h-full">
        {/* Neural network nodes */}
        <circle cx="15" cy="20" r="4" fill="rgba(99,102,241,0.6)" />
        <circle cx="15" cy="40" r="4" fill="rgba(99,102,241,0.6)" />
        <circle cx="15" cy="60" r="4" fill="rgba(99,102,241,0.6)" />
        <circle cx="40" cy="25" r="4" fill="rgba(139,92,246,0.7)" />
        <circle cx="40" cy="45" r="4" fill="rgba(139,92,246,0.7)" />
        <circle cx="40" cy="65" r="4" fill="rgba(139,92,246,0.7)" />
        <circle cx="65" cy="30" r="4" fill="rgba(167,139,250,0.8)" />
        <circle cx="65" cy="50" r="4" fill="rgba(167,139,250,0.8)" />
        {/* Connections */}
        <line x1="19" y1="20" x2="36" y2="25" stroke="rgba(99,102,241,0.3)" strokeWidth="1" />
        <line x1="19" y1="20" x2="36" y2="45" stroke="rgba(99,102,241,0.2)" strokeWidth="1" />
        <line x1="19" y1="40" x2="36" y2="25" stroke="rgba(99,102,241,0.2)" strokeWidth="1" />
        <line x1="19" y1="40" x2="36" y2="45" stroke="rgba(99,102,241,0.3)" strokeWidth="1" />
        <line x1="19" y1="40" x2="36" y2="65" stroke="rgba(99,102,241,0.2)" strokeWidth="1" />
        <line x1="19" y1="60" x2="36" y2="45" stroke="rgba(99,102,241,0.2)" strokeWidth="1" />
        <line x1="19" y1="60" x2="36" y2="65" stroke="rgba(99,102,241,0.3)" strokeWidth="1" />
        <line x1="44" y1="25" x2="61" y2="30" stroke="rgba(139,92,246,0.3)" strokeWidth="1" />
        <line x1="44" y1="25" x2="61" y2="50" stroke="rgba(139,92,246,0.2)" strokeWidth="1" />
        <line x1="44" y1="45" x2="61" y2="30" stroke="rgba(139,92,246,0.2)" strokeWidth="1" />
        <line x1="44" y1="45" x2="61" y2="50" stroke="rgba(139,92,246,0.3)" strokeWidth="1" />
        <line x1="44" y1="65" x2="61" y2="50" stroke="rgba(139,92,246,0.2)" strokeWidth="1" />
        {/* Probability distribution curve */}
        <path d="M10 72 Q25 58 40 72 Q55 86 70 72" stroke="rgba(167,139,250,0.5)" strokeWidth="1.5" fill="none" />
      </svg>
    ),
  },
  {
    tag: "Web Dev",
    title: "Personal Website (v1)",
    description:
      "My first portfolio site — a responsive React SPA deployed on GitHub Pages.",
    details:
      "Built with React 19 and Vite 7, featuring multi-page navigation, smooth animations, and automatic deployment via GitHub Actions. This was the static predecessor to the current Next.js site you're looking at right now.",
    techs: ["React", "Vite", "CSS3", "GitHub Pages"],
    status: "Completed",
    link: "https://oliverwu1024.github.io/",
    github: "https://github.com/oliverwu1024/oliverwu1024.github.io",
    gradient: "from-orange-500/20 via-rose-500/20 to-pink-500/20",
    icon: (
      <svg viewBox="0 0 80 80" fill="none" className="w-full h-full">
        {/* Browser window */}
        <rect x="8" y="12" width="64" height="56" rx="6" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.3)" strokeWidth="1.5" />
        {/* Title bar */}
        <line x1="8" y1="24" x2="72" y2="24" stroke="rgba(255,255,255,0.2)" strokeWidth="1" />
        <circle cx="16" cy="18" r="2" fill="rgba(239,68,68,0.6)" />
        <circle cx="23" cy="18" r="2" fill="rgba(234,179,8,0.6)" />
        <circle cx="30" cy="18" r="2" fill="rgba(34,197,94,0.6)" />
        {/* URL bar */}
        <rect x="36" y="15" width="30" height="6" rx="2" fill="rgba(255,255,255,0.08)" />
        {/* Content lines */}
        <rect x="14" y="30" width="24" height="3" rx="1" fill="rgba(251,146,60,0.5)" />
        <rect x="14" y="37" width="52" height="2" rx="1" fill="rgba(255,255,255,0.15)" />
        <rect x="14" y="43" width="44" height="2" rx="1" fill="rgba(255,255,255,0.1)" />
        <rect x="14" y="49" width="48" height="2" rx="1" fill="rgba(255,255,255,0.1)" />
        {/* Code bracket */}
        <text x="44" y="62" fontFamily="monospace" fontSize="14" fill="rgba(251,146,60,0.5)">&lt;/&gt;</text>
      </svg>
    ),
  },
];

const STATUS_ORDER: Record<string, number> = {
  "In Progress": 0,
  "Done / Updating": 1,
  "Preprint": 1,
  "Completed": 2,
};

const sortedProjects = [...projects].sort(
  (a, b) => (STATUS_ORDER[a.status] ?? 99) - (STATUS_ORDER[b.status] ?? 99)
);

export default function ProjectCards() {
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
      {sortedProjects.map((project) => {
        const isOpen = expanded === project.title;
        return (
          <div
            key={project.title}
            className="card-hover group relative rounded-2xl bg-surface border border-foreground/5 overflow-hidden"
          >
            {/* Top gradient accent */}
            <div className="absolute top-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-accent/50 to-transparent" />

            {/* Preview visual */}
            <div className={`relative h-44 bg-gradient-to-br ${project.gradient} flex items-center justify-center overflow-hidden`}>
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,rgba(255,255,255,0.03),transparent_70%)]" />
              <div className="w-28 h-28 opacity-80">
                {project.icon}
              </div>
            </div>

            {/* Content */}
            <div className="p-6 sm:p-8">
              <div className="flex items-center gap-3 mb-4">
                <span className="text-xs font-mono px-3 py-1 rounded-full bg-accent/10 text-accent border border-accent/20">
                  {project.tag}
                </span>
                <span className={`flex items-center gap-1.5 text-xs ${
                  project.status === "Completed" ? "text-green-400" :
                  project.status === "In Progress" ? "text-yellow-400" :
                  project.status === "Done / Updating" ? "text-emerald-400" :
                  "text-blue-400"
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${
                    project.status === "Completed" ? "bg-green-400" :
                    project.status === "In Progress" ? "bg-yellow-400 status-dot" :
                    project.status === "Done / Updating" ? "bg-emerald-400 status-dot" :
                    "bg-blue-400"
                  }`} />
                  {project.status}
                </span>
              </div>

              <h3 className="text-xl font-bold mb-3 group-hover:text-accent transition-colors">
                {project.title}
              </h3>

              <p className="text-sm text-muted leading-relaxed mb-4">
                {project.description}
              </p>

              {/* Expandable details */}
              <div
                className="overflow-hidden transition-all duration-500 ease-in-out"
                style={{ maxHeight: isOpen ? "600px" : "0px", opacity: isOpen ? 1 : 0 }}
              >
                <p className="text-sm text-muted/80 leading-relaxed mb-4 border-t border-foreground/5 pt-4">
                  {project.details}
                </p>
              </div>

              {/* Tech + read more */}
              <div className="flex items-end justify-between gap-4">
                <div className="flex flex-wrap gap-2">
                  {project.techs.map((tech) => (
                    <span
                      key={tech}
                      className="text-xs px-2.5 py-1 rounded-lg bg-surface-2 text-muted border border-foreground/5"
                    >
                      {tech}
                    </span>
                  ))}
                </div>

                <div className="flex items-center gap-3">
                  {project.link && (
                    <a
                      href={project.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm text-muted hover:text-accent transition-colors whitespace-nowrap"
                    >
                      Visit ↗
                    </a>
                  )}
                  {project.github && (
                    <a
                      href={project.github}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm text-muted hover:text-accent transition-colors whitespace-nowrap"
                    >
                      GitHub ↗
                    </a>
                  )}
                  <button
                    onClick={() => setExpanded(isOpen ? null : project.title)}
                    className="text-sm text-accent hover:text-accent-2 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {isOpen ? "Show less" : "Read more →"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
