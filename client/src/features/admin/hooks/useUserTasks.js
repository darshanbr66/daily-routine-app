import { useQuery } from "@tanstack/react-query";

import { getUserTasks } from "../api/admin.api";

export function useUserTasks(userId) {
  return useQuery({
    queryKey: ["admin", "user", userId, "tasks"],

    queryFn: () => getUserTasks(userId),

    enabled: !!userId,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}