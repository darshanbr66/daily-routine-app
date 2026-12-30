import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";

const DELAY_MS = 300;

/** Tells `onChange` once typing pauses, and follows Back and links. */
function SearchField({ label, value, onChange }) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  const latest = useRef(onChange);

  if (value !== shown) {
    setShown(value);
    // Not while typing goes on: `value` is then only an earlier state of it
    if (value !== text.trim()) setText(value);
  }

  useEffect(() => {
    latest.current = onChange;
  });

  useEffect(() => {
    if (text.trim() === value) return undefined;
    const timer = setTimeout(() => latest.current(text.trim()), DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, value]);

  return (
    <div className="relative w-full lg:max-w-sm">
      <Search className="absolute top-3 left-3 h-4 w-4 text-slate-400" />
      <input
        type="search"
        aria-label={label}
        placeholder={`${label}...`}
        maxLength={100}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-10 transition outline-none focus:border-indigo-500"
      />
    </div>
  );
}

export default SearchField;
