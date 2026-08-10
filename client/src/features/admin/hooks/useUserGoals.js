import { useQuery } from "@tanstack/react-query";

import { getUserGoals } from "../api/admin.api";

export function useUserGoals(userId) {
  return useQuery({
    queryKey: [
      "admin",
      "user",
      userId,
      "goals",
    ],

    queryFn: () => getUserGoals(userId),

    enabled: !!userId,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}