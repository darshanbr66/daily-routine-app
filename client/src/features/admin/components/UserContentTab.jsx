import { useState } from "react";
import { useParams } from "react-router-dom";

import ListMessage from "./ListMessage";
import Pagination from "./Pagination";

/**
 * The frame of a content tab: its page and its loading, error and empty
 * messages. `children(data)` shows the items.
 */
function UserContentTab({ name, useContent, children }) {
  const { id } = useParams();
  const [page, setPage] = useState(1);
  const { data, isLoading, isError, isPlaceholderData, refetch } = useContent(id, page);

  if (isLoading) return <ListMessage>Loading {name}...</ListMessage>;
  if (isError) {
    return (
      <ListMessage error onRetry={refetch}>
        Failed to load {name}.
      </ListMessage>
    );
  }

  return (
    <div className="space-y-5">
      {data.items.length === 0 ? (
        <ListMessage>No {name} found.</ListMessage>
      ) : (
        children(data)
      )}
      <Pagination
        pagination={data.pagination}
        disabled={isPlaceholderData}
        onPageChange={setPage}
      />
    </div>
  );
}

export default UserContentTab;
