import { GROUP_TYPES } from "../lib/validation";
import { COLOR_CLASSES } from "../lib/colors";

const fallbackIcon = (type) => (GROUP_TYPES.find((t) => t.value === type) || GROUP_TYPES[4]).icon;

function GroupAvatar({ group, size = "md" }) {
  const sizes = { sm: "h-9 w-9 text-lg", md: "h-12 w-12 text-2xl", lg: "h-14 w-14 text-3xl" };
  return (
    <div
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-2xl ${sizes[size]} ${COLOR_CLASSES[group.color] || COLOR_CLASSES.indigo}`}
    >
      {group.icon || fallbackIcon(group.type)}
    </div>
  );
}

export default GroupAvatar;
