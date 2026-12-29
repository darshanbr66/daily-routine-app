import { useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * A second click confirms: reversing moves money. `reverse` is the
 * mutation, `label` says what is reversed.
 */
function ReverseButton({ id, label, reverse }) {
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-label={`Reverse: ${label}`}
        onClick={() => setAsking(true)}
      >
        Reverse
      </Button>
    );
  }

  return (
    <span className="flex gap-1">
      <Button
        type="button"
        variant="destructive"
        size="xs"
        autoFocus
        disabled={reverse.isPending}
        onClick={() =>
          reverse.mutate(id, { onSettled: () => setAsking(false) })
        }
      >
        Confirm
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => setAsking(false)}
      >
        Cancel
      </Button>
    </span>
  );
}

export default ReverseButton;
