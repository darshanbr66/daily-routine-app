import { lazy, Suspense } from "react";

// The editor (Tiptap/ProseMirror) is large; load it only when a note
// is being written or edited.
const RichTextEditor = lazy(() => import("./RichTextEditor"));

function EditorFallback() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading editor"
      className="min-h-[13rem] animate-pulse rounded-lg border bg-slate-50"
    />
  );
}

function LazyRichTextEditor(props) {
  return (
    <Suspense fallback={<EditorFallback />}>
      <RichTextEditor {...props} />
    </Suspense>
  );
}

export default LazyRichTextEditor;
