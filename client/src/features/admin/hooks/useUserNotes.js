import { useUserContent } from "./useUserContent";

export const useUserNotes = (userId, page) =>
  useUserContent(userId, "notes", page);
