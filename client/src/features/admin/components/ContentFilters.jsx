import SearchField from "./SearchField";

/** filters: [{ name, label, options: [[value, text]], isShown(params)? }] */
function ContentFilters({ searchLabel, filters, params, onChange }) {
  const shown = filters.filter(({ isShown }) => !isShown || isShown(params));

  return (
    <div className="flex flex-col gap-4 rounded-2xl border bg-white p-4 shadow-sm lg:flex-row lg:items-center lg:justify-between">
      {searchLabel && (
        <SearchField
          label={searchLabel}
          value={params.search}
          onChange={(search) => onChange({ search })}
        />
      )}
      <div className="flex flex-wrap gap-3">
        {shown.map(({ name, label, options }) => (
          <select
            key={name}
            aria-label={label}
            value={params[name]}
            onChange={(event) => onChange({ [name]: event.target.value })}
            className="max-w-full rounded-lg border border-slate-300 px-3 py-2"
          >
            {options.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        ))}
      </div>
    </div>
  );
}

export default ContentFilters;
