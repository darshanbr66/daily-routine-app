import { useUserContent } from "./useUserContent";

export const useUserGoals = (userId, page) =>
  useUserContent(userId, "goals", page);
