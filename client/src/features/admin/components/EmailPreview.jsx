import { useState } from "react";

import { Button } from "@/components/ui/button";

import { usePreview } from "../hooks/useAnnouncements";
import { errorMessage } from "../hooks/useUserActions";
import ListMessage from "./ListMessage";

const WIDTHS = { Desktop: "100%", Phone: "375px" };

/** The server's email. The sandbox keeps it from running or opening anything. */
function EmailPreview({ announcementId }) {
  const [size, setSize] = useState("Desktop");
  const { data, error, isLoading, refetch } = usePreview(announcementId, true);

  if (isLoading) return <ListMessage>Loading the preview...</ListMessage>;
  if (error) {
    return (
      <ListMessage error onRetry={refetch}>
        {errorMessage(error, "The preview could not be loaded.")}
      </ListMessage>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-sm break-words text-slate-600">
          Subject:{" "}
          <strong className="text-slate-900">{data.subject || "None yet"}</strong>
        </p>
        <div className="flex gap-2">
          {Object.keys(WIDTHS).map((name) => (
            <Button
              key={name}
              type="button"
              size="lg"
              variant={size === name ? "default" : "outline"}
              aria-pressed={size === name}
              onClick={() => setSize(name)}
            >
              {name}
            </Button>
          ))}
        </div>
      </div>
      <iframe
        title="Email preview"
        sandbox=""
        srcDoc={data.html}
        style={{ width: WIDTHS[size] }}
        className="mx-auto block h-[600px] max-w-full rounded-xl border border-slate-200 bg-white"
      />
    </div>
  );
}

export default EmailPreview;
