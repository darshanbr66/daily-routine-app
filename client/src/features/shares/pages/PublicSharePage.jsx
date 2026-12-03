import { Link, useParams } from "react-router-dom";
import { useSelector } from "react-redux";

import SharedNoteView from "../components/SharedNoteView";

/**
 * Public page for share links: /s/:token
 * Works without signing in.
 */
function PublicSharePage() {
  const { token } = useParams();
  const { isAuthenticated } = useSelector((state) => state.auth);

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <Link to="/" className="flex min-w-0 items-center gap-2">
            <img
              src="/logo-icon.png"
              alt="Daily Routine"
              className="h-8 w-8 shrink-0 object-contain"
            />
            <span className="truncate font-bold text-indigo-600">
              Daily Routine
            </span>
          </Link>

          <Link
            to={isAuthenticated ? "/dashboard/shared" : "/login"}
            className="shrink-0 text-sm font-medium text-indigo-600 hover:underline"
          >
            {isAuthenticated ? "Go to dashboard" : "Sign in"}
          </Link>
        </div>
      </header>

      <main className="px-4 py-6 sm:py-8">
        <SharedNoteView token={token} />
      </main>
    </div>
  );
}

export default PublicSharePage;
