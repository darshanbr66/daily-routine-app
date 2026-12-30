import { useUserGoals } from "../hooks/useUserGoals";
import UserContentTab from "./UserContentTab";
import UserGoalCard from "./UserGoalCard";

function UserGoals() {
  return (
    <UserContentTab name="goals" useContent={useUserGoals}>
      {({ items }) => (
        <div className="space-y-4">
          {items.map((goal) => (
            <UserGoalCard key={goal._id} goal={goal} />
          ))}
        </div>
      )}
    </UserContentTab>
  );
}

export default UserGoals;
