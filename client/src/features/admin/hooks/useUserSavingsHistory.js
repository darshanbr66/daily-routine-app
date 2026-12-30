import { useUserContent } from "./useUserContent";

export const useUserSavingsHistory = (userId, params) =>
  useUserContent(userId, "savings/history", params);
