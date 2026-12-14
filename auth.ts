import NextAuth from "next-auth";
import GitHub from "next-auth/providers/github";

/**
 * Single-owner auth. Only the GitHub account whose *numeric* user id matches
 * ALLOWED_GITHUB_ID can ever get a session (numeric ids never change, unlike
 * usernames). Everyone else is rejected at sign-in, so a session existing at
 * all already implies "owner" — but we still re-check the id everywhere data
 * is read (see lib/portfolio/access.ts).
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [GitHub],
  session: { strategy: "jwt", maxAge: 60 * 60 * 12 }, // 12h, encrypted cookie
  pages: {
    // Failed / rejected sign-ins land on the home page, revealing nothing.
    error: "/",
  },
  callbacks: {
    signIn({ account, profile }) {
      const allowed = process.env.ALLOWED_GITHUB_ID;
      if (!allowed || account?.provider !== "github") return false;
      return String(profile?.id) === allowed;
    },
    jwt({ token, account, profile }) {
      if (account?.provider === "github" && profile?.id != null) {
        token.githubId = String(profile.id);
      }
      return token;
    },
    session({ session, token }) {
      session.user.githubId =
        typeof token.githubId === "string" ? token.githubId : undefined;
      return session;
    },
  },
});

declare module "next-auth" {
  interface Session {
    user: { githubId?: string } & import("next-auth").DefaultSession["user"];
  }
}
