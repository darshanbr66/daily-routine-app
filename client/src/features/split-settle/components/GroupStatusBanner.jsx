import dayjs from "dayjs";
import { FaArchive, FaLock, FaUserClock } from "react-icons/fa";

import { lockBannerText } from "../lib/balances";

/**
 * One banner per state that limits what the viewer can do
 * (UI guidelines: former member, financial lock, archived).
 */
function Banner({ icon: Icon, tone, title, children, footer = null }) {
  const tones = {
    amber: "border-amber-200 bg-amber-50 text-amber-900",
    slate: "border-slate-200 bg-slate-50 text-slate-800",
    sky: "border-sky-200 bg-sky-50 text-sky-900",
  };
  return (
    <div role="status" className={`flex items-start gap-3 rounded-xl border px-4 py-3 text-sm ${tones[tone]}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div>
        <p className="font-semibold">{title}</p>
        {children && <p className="mt-0.5">{children}</p>}
        {footer && <p className="mt-1 text-xs opacity-80">{footer}</p>}
      </div>
    </div>
  );
}

function GroupStatusBanner({ group }) {
  const banners = [];
  if (group.access === "former") {
    banners.push(
      <Banner key="former" icon={FaUserClock} tone="slate" title="You're no longer a member of this group">
        You can still see the group, but you can't make changes. Ask an admin to add you back.
      </Banner>
    );
  }
  const lockText = lockBannerText(group, (date) => dayjs(date).format("D MMM"));
  if (lockText) {
    // only the public reference and the date: never internal ids or reasons (R6, S5)
    banners.push(
      <Banner key="locked" icon={FaLock} tone="amber" title={lockText.title} footer={lockText.footer}>
        {lockText.body}
      </Banner>
    );
  }
  if (group.status === "archived") {
    banners.push(
      <Banner key="archived" icon={FaArchive} tone="sky" title="This group is archived">
        It's read-only. The owner or an admin can unarchive it.
      </Banner>
    );
  }
  if (banners.length === 0) return null;
  return <div className="space-y-2">{banners}</div>;
}

export default GroupStatusBanner;
