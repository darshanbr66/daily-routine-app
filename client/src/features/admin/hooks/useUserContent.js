import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { getUserContent } from "../api/admin.api";

/** One page of a content tab. */
export function useUserContent(userId, kind, page) {
  return useQuery({
    queryKey: ["admin", "user", userId, kind, page],

    queryFn: () => getUserContent(userId, kind, { page }),

    enabled: !!userId,

    placeholderData: keepPreviousData,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}
