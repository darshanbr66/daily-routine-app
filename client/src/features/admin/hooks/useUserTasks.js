import { useUserContent } from "./useUserContent";

export const useUserTasks = (userId, page) =>
  useUserContent(userId, "tasks", page);
