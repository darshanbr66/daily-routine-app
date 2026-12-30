import { useUserRoutines } from "../hooks/useUserRoutines";
import UserContentTab from "./UserContentTab";
import UserRoutineCard from "./UserRoutineCard";

function UserRoutines() {
  return (
    <UserContentTab name="routines" useContent={useUserRoutines}>
      {({ items }) => (
        <div className="space-y-4">
          {items.map((routine) => (
            <UserRoutineCard key={routine._id} routine={routine} />
          ))}
        </div>
      )}
    </UserContentTab>
  );
}

export default UserRoutines;
