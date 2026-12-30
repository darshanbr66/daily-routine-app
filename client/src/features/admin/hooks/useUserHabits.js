import { useUserContent } from "./useUserContent";

export const useUserHabits = (userId, page) =>
  useUserContent(userId, "habits", page);
