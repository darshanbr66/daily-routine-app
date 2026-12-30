/** Loading, empty and error messages in the place of a list. */
function ListMessage({ children, error = false, onRetry }) {
  return (
    <div
      role={error ? "alert" : "status"}
      className={`rounded-2xl border p-6 text-center ${
        error
          ? "border-red-200 bg-red-50 text-red-600"
          : "border-slate-200 bg-white text-slate-500"
      }`}
    >
      <p>{children}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 text-sm font-medium text-indigo-600 underline"
        >
          Try again
        </button>
      )}
    </div>
  );
}

export default ListMessage;
