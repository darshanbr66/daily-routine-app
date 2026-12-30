import { useParams } from "react-router-dom";

import { useListParams } from "../hooks/useListParams";
import { toQuery } from "../lib/listParams";
import ContentFilters from "./ContentFilters";
import ListMessage from "./ListMessage";
import Pagination from "./Pagination";

const NONE = {};

/**
 * The frame of a content tab: search, filters and page (kept in the
 * address), and its loading, error and empty messages. `defaults` must be
 * a constant. `children(data, params)` shows the items.
 */
function UserContentTab({
  name,
  useContent,
  defaults = NONE,
  searchLabel,
  filters = [],
  emptyMessage,
  children,
}) {
  const { id } = useParams();
  const [params, change] = useListParams(defaults);
  const { data, isLoading, isError, isPlaceholderData, refetch } = useContent(
    id,
    toQuery(params)
  );
  const isFiltered = Object.keys(defaults).some(
    (key) => params[key] !== defaults[key]
  );

  return (
    <div className="space-y-5">
      {(searchLabel || filters.length > 0) && (
        <ContentFilters
          searchLabel={searchLabel}
          filters={filters}
          params={params}
          onChange={change}
        />
      )}
      {isLoading ? (
        <ListMessage>Loading {name}...</ListMessage>
      ) : isError ? (
        <ListMessage error onRetry={refetch}>
          Failed to load {name}.
        </ListMessage>
      ) : data.items.length === 0 ? (
        <ListMessage>
          {isFiltered
            ? `No ${name} match.`
            : (emptyMessage ?? `No ${name} found.`)}
        </ListMessage>
      ) : (
        children(data, params)
      )}
      <Pagination
        pagination={data?.pagination}
        disabled={isPlaceholderData}
        onPageChange={(page) => change({ page })}
      />
    </div>
  );
}

export default UserContentTab;
