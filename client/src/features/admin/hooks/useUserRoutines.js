import { useQuery } from "@tanstack/react-query";

import { getUserRoutines } from "../api/admin.api";

export function useUserRoutines(
  userId,
  params = {}
) {
  return useQuery({
    queryKey: [
      "admin",
      "user",
      userId,
      "routines",
      params,
    ],

    queryFn: () =>
      getUserRoutines(
        userId,
        params
      ),

    enabled: !!userId,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}