import { Link } from "react-router-dom";

/** A number with its name; a link when `to` is given. */
function StatCard({ label, value, note, to }) {
  const content = (
    <>
      <p className="text-sm font-medium text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-bold break-words text-slate-900">
        {value}
      </p>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
    </>
  );
  const card = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";

  return to ? (
    <Link
      to={to}
      className={`${card} transition hover:border-indigo-300 hover:shadow-lg`}
    >
      {content}
    </Link>
  ) : (
    <div className={card}>{content}</div>
  );
}

export default StatCard;
