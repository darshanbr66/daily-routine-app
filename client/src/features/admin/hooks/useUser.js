import { useQuery } from "@tanstack/react-query";

import { getUser } from "../api/admin.api";

export function useUser(userId) {
  return useQuery({
    queryKey: ["admin", "user", userId],

    queryFn: () => getUser(userId),

    enabled: !!userId,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}