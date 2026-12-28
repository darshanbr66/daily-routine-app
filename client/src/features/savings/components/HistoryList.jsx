import { Button } from "@/components/ui/button";
import ErrorState from "@/components/common/ErrorState";
import LoadingState from "@/components/common/LoadingState";

/** Newest-first records from an infinite query, with "Show older". */
function HistoryList({ query, emptyText, renderItem }) {
  if (query.isPending) return <LoadingState message="Loading history..." />;
  if (query.isError && !query.data) {
    return <ErrorState onRetry={() => query.refetch()} />;
  }

  const items = query.data.pages.flatMap((page) => page.items);
  if (items.length === 0) return <p className="text-slate-500">{emptyText}</p>;

  return (
    <>
      <ul className="divide-y divide-gray-200">
        {items.map((item) => (
          <li key={item.id} className="py-2">
            {renderItem(item)}
          </li>
        ))}
      </ul>

      {query.hasNextPage && (
        <Button
          variant="outline"
          className="mt-4 w-full"
          disabled={query.isFetchingNextPage}
          onClick={() => query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? "Loading..." : "Show older"}
        </Button>
      )}
    </>
  );
}

export default HistoryList;
