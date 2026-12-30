import { useUserContent } from "./useUserContent";

export const useUserNotes = (userId, params) =>
  useUserContent(userId, "notes", params);
