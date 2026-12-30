import StartDateForm from "./StartDateForm";

/** Shown instead of the chart until a start date is chosen. */
function StartDateSetup({ range, onSaved }) {
  return (
    <section
      aria-labelledby="start-date-title"
      className="mx-auto mt-6 max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <h2 id="start-date-title" className="text-xl font-semibold text-slate-900">
        When would you like to start your savings challenge?
      </h2>
      <p className="text-sm text-slate-600">
        It runs until December 31 of the same year. You can pick an earlier
        date if you have already begun, and change it until you save your
        first day.
      </p>
      <StartDateForm
        range={range}
        submitLabel="Start my challenge"
        onSaved={onSaved}
      />
    </section>
  );
}

export default StartDateSetup;
