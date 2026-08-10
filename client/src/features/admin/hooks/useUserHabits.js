import { useQuery } from "@tanstack/react-query";

import { getUserHabits } from "../api/admin.api";

export function useUserHabits(userId) {
  return useQuery({
    queryKey: [
      "admin",
      "user",
      userId,
      "habits",
    ],

    queryFn: () => getUserHabits(userId),

    enabled: !!userId,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}