import { Link, useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";

import SharedNoteView from "../components/SharedNoteView";

/**
 * In-app view of a shared note: /dashboard/shared/:token
 */
function SharedNoteDashboardPage() {
  const { token } = useParams();

  return (
    <div className="space-y-6">
      <Link
        to="/dashboard/shared"
        className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-indigo-600"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Shared
      </Link>

      <SharedNoteView token={token} />
    </div>
  );
}

export default SharedNoteDashboardPage;
