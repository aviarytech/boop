import { Link } from "react-router-dom";
import { PublicHeader, publicNavButton, publicNavLink } from "../components/PublicHeader";
import { usePageTitle } from "../hooks/usePageTitle";

export function NotFound() {
  usePageTitle("Page not found");
  return (
    <div className="h-full overflow-y-auto bg-[var(--boop-bg)] text-[var(--boop-ink)]">
      <PublicHeader>
        <Link to="/login" className={publicNavLink}>Sign in</Link>
      </PublicHeader>
      <main className="mx-auto max-w-xl px-5 py-16 text-center">
        <p className="font-semibold text-[var(--boop-accent-ink)]">404</p>
        <h1 className="mt-2 text-4xl font-extrabold tracking-tight">Page not found</h1>
        <p className="mt-3 mb-6 text-[var(--boop-muted)]">Check the link or start again from the homepage.</p>
        <Link to="/" className={publicNavButton}>Back to boop</Link>
      </main>
    </div>
  );
}
