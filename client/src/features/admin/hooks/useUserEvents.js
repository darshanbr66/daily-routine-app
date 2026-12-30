import { useUserContent } from "./useUserContent";

export const useUserEvents = (userId, page) =>
  useUserContent(userId, "events", page);
