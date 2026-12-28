/**
 * Sends ticks to the server, one request at a time per day, so quick
 * clicks on the same day can't arrive out of order. Only the latest
 * choice is sent after the current request; other days go in parallel.
 *
 * send({ year, day, saved }) → promise of the entry as the server has it
 * onError(error, { year, entry }) — entry is the last state the server is
 *                                   known to have
 * onIdle(year)               — nothing left to send for that year
 *
 * set() gets the entry as it was before the click.
 */
export const createSaveQueue = ({ send, onError, onIdle }) => {
  const jobs = new Map();

  const run = async (key, job) => {
    const { year, day } = job;
    try {
      while (job.wanted !== job.confirmed) {
        const saved = job.wanted;
        job.entry = await send({ year, day, saved });
        job.confirmed = saved;
      }
    } catch (error) {
      onError(error, { year, entry: job.entry });
    } finally {
      jobs.delete(key);
      if (![...jobs.values()].some((other) => other.year === year)) {
        onIdle(year);
      }
    }
  };

  return {
    set({ year, day, saved, entry }) {
      const key = `${year}:${day}`;
      const current = jobs.get(key);
      if (current) {
        current.wanted = saved;
        return;
      }
      const job = { year, day, entry, wanted: saved, confirmed: !saved };
      jobs.set(key, job);
      run(key, job);
    },
  };
};
