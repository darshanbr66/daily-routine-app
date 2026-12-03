import { useMemo } from "react";

import { cn } from "@/lib/utils";
import { isRichText, sanitizeRichText } from "@/lib/richText";
import { adaptRichTextColors } from "@/lib/noteColors";

/**
 * Sanitize, adjust colours for the background, then sanitize again so the
 * HTML that is inserted is always DOMPurify output.
 */
const renderHtml = (content, background) => {
  const doc = new DOMParser().parseFromString(
    sanitizeRichText(content),
    "text/html"
  );
  adaptRichTextColors(doc.body, background);
  return sanitizeRichText(doc.body.innerHTML);
};

/**
 * Read-only note content.
 * Rich text is sanitized before it is inserted; plain-text (older)
 * notes are rendered as text, never as HTML.
 *
 * background: the colour the content sits on (a note colour), so
 * highlights and user text colours can be kept readable on it.
 * Text colours come from --note-* variables when inside a note surface.
 */
function RichContent({
  content,
  background = "#FFFFFF",
  className,
  emptyText = "No content",
}) {
  const html = useMemo(
    () => (isRichText(content) ? renderHtml(content, background) : null),
    [content, background]
  );

  if (!content) {
    return (
      <p
        className={cn(
          "italic text-[color:var(--note-muted,#64748b)]",
          className
        )}
      >
        {emptyText}
      </p>
    );
  }

  if (html === null) {
    return (
      <p
        className={cn(
          "whitespace-pre-wrap break-words text-[color:var(--note-body,#1e293b)]",
          className
        )}
      >
        {content}
      </p>
    );
  }

  return (
    <div
      className={cn("rich-text text-[color:var(--note-body,#1e293b)]", className)}
      // Sanitized above with an allow-list (see lib/richText.js)
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export default RichContent;
