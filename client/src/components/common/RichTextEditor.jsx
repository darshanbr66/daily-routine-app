import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import Highlight from "@tiptap/extension-highlight";
import { Placeholder } from "@tiptap/extensions";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Underline as UnderlineIcon,
  Undo2,
  Unlink,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { normalizeLinkHref, toEditorHtml } from "@/lib/richText";

const TEXT_COLORS = [
  { name: "Default", value: null },
  { name: "Gray", value: "#64748b" },
  { name: "Red", value: "#dc2626" },
  { name: "Orange", value: "#ea580c" },
  { name: "Green", value: "#16a34a" },
  { name: "Blue", value: "#2563eb" },
  { name: "Purple", value: "#9333ea" },
  { name: "Pink", value: "#db2777" },
];

const HIGHLIGHTS = [
  { name: "None", value: null },
  { name: "Yellow", value: "#fef08a" },
  { name: "Green", value: "#bbf7d0" },
  { name: "Blue", value: "#bfdbfe" },
  { name: "Pink", value: "#fbcfe8" },
  { name: "Orange", value: "#fed7aa" },
  { name: "Purple", value: "#e9d5ff" },
];

const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform || "");
const MOD = isMac ? "⌘" : "Ctrl";

function ToolButton({ label, shortcut, icon: Icon, active, disabled, onClick }) {
  const title = shortcut ? `${label} (${shortcut})` : label;

  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      disabled={disabled}
      // Keep the editor's selection when clicking a button
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:ring-2 focus-visible:ring-indigo-300 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40",
        active && "bg-indigo-100 text-indigo-700 hover:bg-indigo-100 hover:text-indigo-800"
      )}
    >
      <Icon className="size-4" />
    </button>
  );
}

function Divider() {
  return <span aria-hidden className="mx-0.5 h-5 w-px shrink-0 bg-slate-200" />;
}

function SwatchMenu({ label, icon: Icon, swatches, current, onPick, kind }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={label}
          aria-label={label}
          onMouseDown={(e) => e.preventDefault()}
          className={cn(
            "relative inline-flex size-8 shrink-0 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:ring-2 focus-visible:ring-indigo-300 focus-visible:outline-none",
            current && "bg-indigo-50"
          )}
        >
          <Icon className="size-4" />
          <span
            aria-hidden
            className="absolute bottom-1 left-1/2 h-0.5 w-4 -translate-x-1/2 rounded-full"
            style={{ backgroundColor: current || "transparent" }}
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-auto p-2"
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <div className="grid grid-cols-4 gap-1.5">
          {swatches.map((swatch) => (
            <DropdownMenuItem
              key={swatch.name}
              title={swatch.name}
              aria-label={`${label}: ${swatch.name}`}
              onSelect={() => onPick(swatch.value)}
              className="flex size-8 items-center justify-center rounded-md border p-0"
              style={
                kind === "highlight" && swatch.value
                  ? { backgroundColor: swatch.value }
                  : undefined
              }
            >
              {kind === "color" ? (
                <span
                  className="text-sm font-semibold"
                  style={{ color: swatch.value || "inherit" }}
                >
                  A
                </span>
              ) : (
                !swatch.value && <span className="text-xs text-slate-500">∅</span>
              )}
            </DropdownMenuItem>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LinkBar({ editor, initial, onClose }) {
  const [href, setHref] = useState(initial);
  const [error, setError] = useState("");

  const apply = () => {
    const normalized = normalizeLinkHref(href);

    if (normalized === null) {
      setError("Only http, https and email links are allowed.");
      return;
    }

    const chain = editor.chain().focus().extendMarkRange("link");
    if (!normalized) chain.unsetLink().run();
    else chain.setLink({ href: normalized }).run();
    onClose();
  };

  return (
    <div className="flex flex-wrap items-center gap-2 border-t bg-slate-50 px-2 py-2">
      <input
        type="text"
        inputMode="url"
        autoFocus
        aria-label="Link address"
        placeholder="https://example.com"
        value={href}
        onChange={(e) => {
          setHref(e.target.value);
          setError("");
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            apply();
          }
        }}
        className="h-8 min-w-0 flex-1 basis-48 rounded-md border bg-white px-2 text-sm outline-none focus:ring-2 focus:ring-indigo-200"
      />
      <div className="flex gap-1.5">
        <button
          type="button"
          onClick={apply}
          className="h-8 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/80"
        >
          Apply
        </button>
        {initial && (
          <button
            type="button"
            onClick={() => {
              editor.chain().focus().extendMarkRange("link").unsetLink().run();
              onClose();
            }}
            className="h-8 rounded-md border bg-white px-3 text-xs font-medium hover:bg-slate-100"
          >
            Remove
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            editor.commands.focus();
            onClose();
          }}
          className="h-8 rounded-md px-2 text-xs text-slate-600 hover:bg-slate-100"
        >
          Cancel
        </button>
      </div>
      {error && <p className="w-full text-xs text-red-600">{error}</p>}
    </div>
  );
}

function Toolbar({ editor, openLinkRef, className }) {
  const [linkOpen, setLinkOpen] = useState(false);

  // Lets the editor's Ctrl/⌘+K shortcut open the link bar
  useEffect(() => {
    openLinkRef.current = () => setLinkOpen(true);
    return () => {
      openLinkRef.current = null;
    };
  }, [openLinkRef]);

  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      h1: e.isActive("heading", { level: 1 }),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      left: e.isActive({ textAlign: "left" }),
      center: e.isActive({ textAlign: "center" }),
      right: e.isActive({ textAlign: "right" }),
      link: e.isActive("link"),
      href: e.getAttributes("link").href || "",
      color: e.getAttributes("textStyle").color || null,
      highlight: e.isActive("highlight")
        ? e.getAttributes("highlight").color || "#fef08a"
        : null,
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });

  const run = (fn) => () => fn(editor.chain().focus()).run();

  return (
    <div className={cn("sticky top-0 z-10 rounded-t-lg border-b bg-white", className)}>
      <div
        role="toolbar"
        aria-label="Formatting"
        className="flex flex-wrap items-center gap-0.5 p-1"
      >
        <ToolButton label="Bold" shortcut={`${MOD}+B`} icon={Bold} active={s.bold} onClick={run((c) => c.toggleBold())} />
        <ToolButton label="Italic" shortcut={`${MOD}+I`} icon={Italic} active={s.italic} onClick={run((c) => c.toggleItalic())} />
        <ToolButton label="Underline" shortcut={`${MOD}+U`} icon={UnderlineIcon} active={s.underline} onClick={run((c) => c.toggleUnderline())} />
        <ToolButton label="Strikethrough" shortcut={`${MOD}+Shift+S`} icon={Strikethrough} active={s.strike} onClick={run((c) => c.toggleStrike())} />
        <Divider />
        <ToolButton label="Heading 1" shortcut={`${MOD}+Alt+1`} icon={Heading1} active={s.h1} onClick={run((c) => c.toggleHeading({ level: 1 }))} />
        <ToolButton label="Heading 2" shortcut={`${MOD}+Alt+2`} icon={Heading2} active={s.h2} onClick={run((c) => c.toggleHeading({ level: 2 }))} />
        <ToolButton label="Heading 3" shortcut={`${MOD}+Alt+3`} icon={Heading3} active={s.h3} onClick={run((c) => c.toggleHeading({ level: 3 }))} />
        <Divider />
        <ToolButton label="Bullet list" shortcut={`${MOD}+Shift+8`} icon={List} active={s.bullet} onClick={run((c) => c.toggleBulletList())} />
        <ToolButton label="Numbered list" shortcut={`${MOD}+Shift+7`} icon={ListOrdered} active={s.ordered} onClick={run((c) => c.toggleOrderedList())} />
        <ToolButton label="Quote" shortcut={`${MOD}+Shift+B`} icon={Quote} active={s.quote} onClick={run((c) => c.toggleBlockquote())} />
        <Divider />
        <ToolButton label="Align left" shortcut={`${MOD}+Shift+L`} icon={AlignLeft} active={s.left} onClick={run((c) => c.setTextAlign("left"))} />
        <ToolButton label="Align center" shortcut={`${MOD}+Shift+E`} icon={AlignCenter} active={s.center} onClick={run((c) => c.setTextAlign("center"))} />
        <ToolButton label="Align right" shortcut={`${MOD}+Shift+R`} icon={AlignRight} active={s.right} onClick={run((c) => c.setTextAlign("right"))} />
        <Divider />
        <SwatchMenu
          kind="color"
          label="Text color"
          icon={Baseline}
          swatches={TEXT_COLORS}
          current={s.color}
          onPick={(value) =>
            value
              ? editor.chain().focus().setColor(value).run()
              : editor.chain().focus().unsetColor().run()
          }
        />
        <SwatchMenu
          kind="highlight"
          label="Highlight"
          icon={Highlighter}
          swatches={HIGHLIGHTS}
          current={s.highlight}
          onPick={(value) =>
            value
              ? editor.chain().focus().setHighlight({ color: value }).run()
              : editor.chain().focus().unsetHighlight().run()
          }
        />
        <ToolButton
          label={s.link ? "Edit link" : "Add link"}
          shortcut={`${MOD}+K`}
          icon={Link2}
          active={s.link || linkOpen}
          onClick={() => setLinkOpen((v) => !v)}
        />
        {s.link && (
          <ToolButton
            label="Remove link"
            icon={Unlink}
            onClick={run((c) => c.extendMarkRange("link").unsetLink())}
          />
        )}
        <Divider />
        <ToolButton
          label="Clear formatting"
          icon={RemoveFormatting}
          onClick={run((c) => c.unsetAllMarks().clearNodes().unsetTextAlign())}
        />
        <ToolButton label="Undo" shortcut={`${MOD}+Z`} icon={Undo2} disabled={!s.canUndo} onClick={run((c) => c.undo())} />
        <ToolButton label="Redo" shortcut={`${MOD}+Shift+Z`} icon={Redo2} disabled={!s.canRedo} onClick={run((c) => c.redo())} />
      </div>

      {linkOpen && (
        <LinkBar
          key={s.href}
          editor={editor}
          initial={s.href}
          onClose={() => setLinkOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * Rich-text editor for note content.
 *
 * value: stored note content (HTML, or plain text from older notes)
 * onChange(html): "" when the editor is empty
 */
function RichTextEditor({
  value = "",
  onChange,
  placeholder = "Write your note...",
  invalid = false,
  className,
  // e.g. "-top-4" to pin flush inside a padded scroll container
  toolbarClassName,
  "aria-label": ariaLabel = "Note content",
}) {
  const lastEmitted = useRef(value);
  const openLinkRef = useRef(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        // Not offered in the toolbar, so not allowed by the sanitizer
        code: false,
        codeBlock: false,
        horizontalRule: false,
        link: {
          openOnClick: false,
          autolink: true,
          defaultProtocol: "https",
          protocols: ["http", "https", "mailto"],
          isAllowedUri: (url) => normalizeLinkHref(url) === url,
          HTMLAttributes: {
            target: "_blank",
            rel: "noopener noreferrer nofollow",
          },
        },
      }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Placeholder.configure({ placeholder }),
    ],
    content: toEditorHtml(value),
    editorProps: {
      attributes: {
        class: "rich-text min-h-40 px-3 py-2.5 text-sm text-slate-800 focus:outline-none",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": ariaLabel,
      },
      handleKeyDown: (view, event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
          event.preventDefault();
          openLinkRef.current?.();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => {
      const html = e.isEmpty ? "" : e.getHTML();
      lastEmitted.current = html;
      onChange?.(html);
    },
  });

  // Load new content when the form resets (e.g. a different note opens)
  useEffect(() => {
    if (!editor || value === lastEmitted.current) return;
    lastEmitted.current = value;
    editor.commands.setContent(toEditorHtml(value), { emitUpdate: false });
  }, [editor, value]);

  if (!editor) return null;

  return (
    <div
      className={cn(
        "min-w-0 rounded-lg border bg-white text-slate-900 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        invalid && "border-destructive",
        className
      )}
    >
      <Toolbar
        editor={editor}
        openLinkRef={openLinkRef}
        className={toolbarClassName}
      />
      <EditorContent editor={editor} />
    </div>
  );
}

export default RichTextEditor;
