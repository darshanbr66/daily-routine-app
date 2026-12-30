/**
 * A list's page, search and filters live in the address, so Back, reload
 * and links keep them. `defaults` lists what a list knows; everything else
 * in the address is left alone.
 */
export const readListParams = (searchParams, defaults) => {
  const page = Number(searchParams.get("page"));
  return {
    ...Object.fromEntries(
      Object.entries(defaults).map(([name, value]) => [name, searchParams.get(name) ?? value])
    ),
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
};

/** The address after a change. Any change but the page's goes to page 1. */
export const changeListParams = (searchParams, defaults, changes) => {
  const next = new URLSearchParams(searchParams);
  if (!("page" in changes)) next.delete("page");
  for (const [name, value] of Object.entries(changes)) {
    const isDefault = name === "page" ? value === 1 : value === defaults[name];
    if (isDefault) next.delete(name);
    else next.set(name, String(value));
  }
  return next;
};

/** What to ask the API for: "all" and empty mean no filter. */
export const toQuery = (params) =>
  Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== "" && value !== "all" && value != null)
  );
