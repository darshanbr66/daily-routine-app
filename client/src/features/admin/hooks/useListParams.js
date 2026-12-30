import { useSearchParams } from "react-router-dom";

import { changeListParams, readListParams } from "../lib/listParams";

/**
 * A list's page, search and filters, kept in the address.
 * `defaults` must be a constant.
 */
export const useListParams = (defaults) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const change = (changes) =>
    setSearchParams((current) => changeListParams(current, defaults, changes), {
      replace: true,
    });
  return [readListParams(searchParams, defaults), change];
};
