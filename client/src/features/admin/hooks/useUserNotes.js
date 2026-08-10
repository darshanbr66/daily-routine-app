import { useQuery } from "@tanstack/react-query";

import { getUserNotes } from "../api/admin.api";

export function useUserNotes(userId, params = {}) {
  return useQuery({
    queryKey: [
      "admin",
      "user",
      userId,
      "notes",
      params,
    ],

    queryFn: () => getUserNotes(userId, params),

    enabled: !!userId,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}