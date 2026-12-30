import { useUserContent } from "./useUserContent";

export const useUserShares = (userId, params) =>
  useUserContent(userId, "shares", params);
