import { useUserContent } from "./useUserContent";

export const useUserRoutines = (userId, params) =>
  useUserContent(userId, "routines", params);
