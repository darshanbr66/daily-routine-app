import { useUserContent } from "./useUserContent";

export const useUserTasks = (userId, params) =>
  useUserContent(userId, "tasks", params);
