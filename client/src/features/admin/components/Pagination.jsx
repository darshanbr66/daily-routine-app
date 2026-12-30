import { Button } from "@/components/ui/button";

/** Previous, next and where you are. Nothing when everything fits. */
function Pagination({ pagination, onPageChange, disabled = false }) {
  if (!pagination || pagination.total === 0) return null;
  const { page, pages, limit, total } = pagination;
  const first = (page - 1) * limit + 1;
  const last = Math.min(page * limit, total);

  return (
    <nav
      aria-label="Pages"
      className="flex flex-wrap items-center justify-between gap-3"
    >
      <p aria-live="polite" className="text-sm text-slate-600">
        {first > total ? `Nothing on page ${page}` : `${first}–${last} of ${total}`}
      </p>

      {(pages > 1 || page > 1) && (
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="lg"
            disabled={disabled || page <= 1}
            onClick={() => onPageChange(Math.min(page - 1, pages))}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="lg"
            disabled={disabled || page >= pages}
            onClick={() => onPageChange(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </nav>
  );
}

export default Pagination;
