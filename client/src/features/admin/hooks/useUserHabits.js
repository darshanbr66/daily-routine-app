import { useUserContent } from "./useUserContent";

export const useUserHabits = (userId, params) =>
  useUserContent(userId, "habits", params);
