import { useUserContent } from "./useUserContent";

export const useUserEvents = (userId, params) =>
  useUserContent(userId, "events", params);
