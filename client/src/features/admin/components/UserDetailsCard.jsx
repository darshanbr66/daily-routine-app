function UserDetailsCard({ user }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-col items-center gap-6 md:flex-row md:items-start">
        {/* Avatar */}

        <div className="flex h-28 w-28 items-center justify-center rounded-full bg-slate-200 text-4xl font-bold text-slate-600">
          {user.firstName?.charAt(0)}
          {user.lastName?.charAt(0)}
        </div>

        {/* User Information */}

        <div className="flex-1">
          <h2 className="text-2xl font-bold text-slate-900">
            {user.firstName} {user.lastName}
          </h2>

          <p className="mt-1 text-slate-600">
            {user.email}
          </p>

          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <InfoCard
              label="Role"
              value={user.role}
            />

            <InfoCard
              label="Status"
              value={user.status}
            />

            <InfoCard
              label="Joined"
              value={new Date(
                user.createdAt
              ).toLocaleDateString()}
            />

            <InfoCard
              label="Last Updated"
              value={new Date(
                user.updatedAt
              ).toLocaleDateString()}
            />

            <InfoCard
              label="Email Verified"
              value={
                user.isEmailVerified
                  ? "Yes"
                  : "No"
              }
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function InfoCard({
  label,
  value,
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
      <p className="text-sm text-slate-500">
        {label}
      </p>

      <p className="mt-1 font-semibold capitalize text-slate-900">
        {value}
      </p>
    </div>
  );
}

export default UserDetailsCard;