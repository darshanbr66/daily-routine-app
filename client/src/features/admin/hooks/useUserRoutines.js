import { useUserContent } from "./useUserContent";

export const useUserRoutines = (userId, page) =>
  useUserContent(userId, "routines", page);
