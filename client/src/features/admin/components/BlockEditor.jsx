import { useId } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";

import LazyRichTextEditor from "@/components/common/LazyRichTextEditor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { imageUrl } from "../api/announcements.api";
import { useUploadImage } from "../hooks/useAnnouncements";

const KINDS = {
  heading: { name: "Heading", empty: { text: "" } },
  text: { name: "Text", empty: { html: "" } },
  image: { name: "Image", empty: { key: "", alt: "" } },
  button: { name: "Button", empty: { label: "", url: "" } },
  divider: { name: "Divider", empty: {} },
};
const MAX_BLOCKS = 50;
const IMAGE_TYPES = "image/jpeg,image/png,image/webp";

function Field({ label, ...props }) {
  return (
    <label className="block space-y-1 text-sm">
      <span className="text-slate-600">{label}</span>
      <Input {...props} />
    </label>
  );
}

function ImageFields({ block, onChange }) {
  const upload = useUploadImage();
  const inputId = useId();

  const choose = (event) => {
    const [file] = event.target.files;
    event.target.value = "";
    if (file) upload.mutate(file, { onSuccess: ({ key }) => onChange({ key }) });
  };

  return (
    <div className="space-y-3">
      {block.key && (
        <img
          src={imageUrl(block.key)}
          alt={block.alt}
          className="max-h-60 max-w-full rounded-xl border border-slate-200"
        />
      )}
      <div className="space-y-1 text-sm">
        <label htmlFor={inputId} className="text-slate-600">
          {upload.isPending
            ? "Uploading..."
            : block.key
              ? "Replace the image"
              : "Choose an image (JPEG, PNG or WebP, up to 900 KB)"}
        </label>
        <input
          id={inputId}
          type="file"
          accept={IMAGE_TYPES}
          disabled={upload.isPending}
          onChange={choose}
          className="block max-w-full"
        />
      </div>
      <Field
        label="Description, shown when images are off"
        maxLength={200}
        value={block.alt}
        onChange={(event) => onChange({ alt: event.target.value })}
      />
    </div>
  );
}

function BlockFields({ block, onChange }) {
  switch (block.type) {
    case "heading":
      return (
        <Field
          label="Heading"
          maxLength={200}
          value={block.text}
          onChange={(event) => onChange({ text: event.target.value })}
        />
      );
    case "text":
      return (
        <div className="rounded-lg border border-slate-300 bg-white">
          <LazyRichTextEditor
            value={block.html}
            onChange={(html) => onChange({ html })}
            placeholder="Write your text..."
            aria-label="Text"
          />
        </div>
      );
    case "image":
      return <ImageFields block={block} onChange={onChange} />;
    case "button":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Button text"
            maxLength={60}
            value={block.label}
            onChange={(event) => onChange({ label: event.target.value })}
          />
          <Field
            label="Link"
            type="url"
            placeholder="https://"
            value={block.url}
            onChange={(event) => onChange({ url: event.target.value })}
          />
        </div>
      );
    default:
      return <hr className="border-slate-300" />;
  }
}

/** Each block has an `id` for this page only; see AnnouncementEditorPage. */
function BlockEditor({ blocks, onChange }) {
  // From the latest list: an upload can finish after other changes
  const update = (id, changes) =>
    onChange((current) =>
      current.map((block) => (block.id === id ? { ...block, ...changes } : block))
    );
  const move = (index, by) =>
    onChange((current) => {
      const next = [...current];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });
  const add = (type) =>
    onChange((current) => [
      ...current,
      { id: crypto.randomUUID(), type, ...KINDS[type].empty },
    ]);

  return (
    <div className="space-y-4">
      {blocks.length === 0 && (
        <p className="text-sm text-slate-500">
          Add a heading, some text, an image or a button.
        </p>
      )}
      {blocks.map((block, index) => {
        const name = `${KINDS[block.type].name}, block ${index + 1}`;
        return (
          <section
            key={block.id}
            aria-label={name}
            className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-700">
                {KINDS[block.type].name}
              </h3>
              <div className="flex gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Move up: ${name}`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Move down: ${name}`}
                  disabled={index === blocks.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove: ${name}`}
                  onClick={() =>
                    onChange((current) => current.filter(({ id }) => id !== block.id))
                  }
                >
                  <Trash2 />
                </Button>
              </div>
            </div>
            <BlockFields
              block={block}
              onChange={(changes) => update(block.id, changes)}
            />
          </section>
        );
      })}
      <div className="flex flex-wrap gap-2">
        {Object.entries(KINDS).map(([type, { name }]) => (
          <Button
            key={type}
            type="button"
            variant="outline"
            size="lg"
            disabled={blocks.length >= MAX_BLOCKS}
            onClick={() => add(type)}
          >
            + {name}
          </Button>
        ))}
      </div>
    </div>
  );
}

export default BlockEditor;
