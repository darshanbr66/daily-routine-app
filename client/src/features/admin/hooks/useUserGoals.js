import { useUserContent } from "./useUserContent";

export const useUserGoals = (userId, params) =>
  useUserContent(userId, "goals", params);
