import { useQuery } from "@tanstack/react-query";

import { getUserEvents } from "../api/admin.api";

export function useUserEvents(userId, params = {}) {
  return useQuery({
    queryKey: [
      "admin",
      "user",
      userId,
      "events",
      params,
    ],

    queryFn: () => getUserEvents(userId, params),

    enabled: !!userId,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}