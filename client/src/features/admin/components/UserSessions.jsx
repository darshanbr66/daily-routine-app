import { useRevokeSessions, useUserSessions } from "../hooks/useUserSessions";
import ConfirmAction from "./ConfirmAction";
import ListMessage from "./ListMessage";

/** "Chrome on Windows" from a browser's long name for itself. */
const deviceName = (userAgent = "") => {
  const find = (names) => names.find(([, pattern]) => pattern.test(userAgent))?.[0];
  const browser = find([
    ["Edge", /Edg/],
    ["Opera", /OPR/],
    ["Firefox", /Firefox|FxiOS/],
    ["Chrome", /Chrome|CriOS/],
    ["Safari", /Safari/],
  ]);
  const system = find([
    ["Android", /Android/],
    ["iPhone", /iPhone/],
    ["iPad", /iPad/],
    ["Windows", /Windows/],
    ["Mac", /Mac OS/],
    ["Linux", /Linux/],
  ]);
  return [browser, system].filter(Boolean).join(" on ") || "Unknown device";
};

const formatTime = (value) => new Date(value).toLocaleString();

function UserSessions({ userId }) {
  const { data: sessions = [], isLoading, isError, refetch } = useUserSessions(userId);
  const revoke = useRevokeSessions(userId);

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Signed-in devices
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            A device that is signed out here may keep working for a few minutes,
            until its current access expires. Blocking works at once.
          </p>
        </div>
        {sessions.length > 0 && (
          <ConfirmAction
            label="Sign out everywhere"
            title="Sign this user out of every device?"
            description="They can sign in again with their password."
            onConfirm={() => revoke.mutateAsync(undefined)}
          />
        )}
      </div>

      {isLoading && <ListMessage>Loading devices...</ListMessage>}
      {isError && (
        <ListMessage error onRetry={refetch}>
          Failed to load devices.
        </ListMessage>
      )}
      {!isLoading && !isError && sessions.length === 0 && (
        <p className="text-sm text-slate-500">Not signed in anywhere.</p>
      )}
      <ul className="divide-y divide-slate-100">
        {sessions.map((session) => (
          <li
            key={session.id}
            className="flex flex-wrap items-center justify-between gap-3 py-3"
          >
            <div className="text-sm text-slate-600">
              <p className="font-medium text-slate-900">
                {deviceName(session.userAgent)}
              </p>
              <p>Signed in {formatTime(session.createdAt)}</p>
              <p>
                Last used {formatTime(session.lastUsedAt)}, expires{" "}
                {formatTime(session.expiresAt)}
              </p>
            </div>
            <ConfirmAction
              label="Sign out"
              title="Sign this device out?"
              description={deviceName(session.userAgent)}
              onConfirm={() => revoke.mutateAsync(session.id)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

export default UserSessions;
