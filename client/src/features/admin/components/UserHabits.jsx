import { useUserHabits } from "../hooks/useUserHabits";
import UserContentTab from "./UserContentTab";
import UserHabitCard from "./UserHabitCard";

function UserHabits() {
  return (
    <UserContentTab name="habits" useContent={useUserHabits}>
      {({ items }) => (
        <div className="space-y-4">
          {items.map((habit) => (
            <UserHabitCard key={habit._id} habit={habit} />
          ))}
        </div>
      )}
    </UserContentTab>
  );
}

export default UserHabits;
