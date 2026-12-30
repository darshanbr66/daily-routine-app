import { Link } from "react-router-dom";

import StatusBadge from "./StatusBadge";

const formatDate = (value) => new Date(value).toLocaleDateString();

function Person({ person }) {
  if (!person) return "Deleted account";
  if (!person.id) return person.email;
  return (
    <>
      <Link
        to={`/dashboard/admin/users/${person.id}`}
        className="text-indigo-600 hover:underline"
      >
        {person.name}
      </Link>{" "}
      <span className="font-normal text-slate-600">({person.email})</span>
    </>
  );
}

function Fact({ label, children }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">
        {label}
      </dt>
      <dd className="mt-1 font-medium break-words text-slate-900">{children}</dd>
    </div>
  );
}

function UserShareCard({ share }) {
  const { owner, recipients, kind, state } = share;
  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <h3 className="min-w-0 text-lg font-semibold break-words text-slate-900">
          {share.title}
        </h3>
        <StatusBadge value={state} />
      </div>
      <dl className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Access">
          {kind === "link" ? "Anyone with the link" : "Chosen people"}
        </Fact>
        <Fact label="Permission">
          {share.permission === "edit" ? "Can edit" : "Can view"}
          {share.includeAttachments ? "" : ", without attachments"}
        </Fact>
        <Fact label="Shared on">{formatDate(share.sharedAt)}</Fact>
        <Fact label={share.endedAt ? "Stopped on" : "Expires on"}>
          {share.endedAt
            ? formatDate(share.endedAt)
            : share.expiresAt
              ? formatDate(share.expiresAt)
              : "Never"}
        </Fact>
        <Fact label="Views">
          {share.views}
          {share.lastViewedAt && `, last on ${formatDate(share.lastViewedAt)}`}
        </Fact>
        {recipients ? (
          kind === "people" && (
            <Fact label={`Shared with (${recipients.length})`}>
              <ul>
                {recipients.map((person) => (
                  <li key={person.email}>
                    <Person person={person} />
                  </li>
                ))}
              </ul>
            </Fact>
          )
        ) : (
          <Fact label="Shared by">
            <Person person={owner} />
          </Fact>
        )}
      </dl>
    </article>
  );
}

export default UserShareCard;
