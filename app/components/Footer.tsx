export default function Footer() {
  return (
    <footer className="border-t border-foreground/5 py-8 px-6">
      <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
        <span className="text-sm text-muted">
          © {new Date().getFullYear()} Oliver. All rights reserved.
          {/* Full page load into the auth flow (not a client-side route). */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a
            href="/api/auth/signin?callbackUrl=%2Fportfolio"
            aria-label="Portfolio"
            rel="nofollow"
            className="ml-2 opacity-30 hover:opacity-100 transition-opacity"
          >
            ·
          </a>
        </span>
        <div className="flex items-center gap-6">
          <a
            href="https://github.com/oliverwu1024"
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-muted hover:text-foreground transition-colors"
          >
            GitHub
          </a>
          <a
            href="https://www.linkedin.com/in/oliverwu1024"
            className="text-sm text-muted hover:text-foreground transition-colors"
          >
            LinkedIn
          </a>
          <a
            href="mailto:oliverwu1024@gmail.com"
            className="text-sm text-muted hover:text-foreground transition-colors"
          >
            Email
          </a>
        </div>
      </div>
    </footer>
  );
}
