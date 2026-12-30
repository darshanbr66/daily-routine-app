import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { getUserContent, getUserView } from "../api/admin.api";

const OPTIONS = {
  staleTime: 1000 * 60 * 5,
  refetchOnWindowFocus: false,
  retry: 1,
};

/** One page of a tab's list, with its search and filters. */
export function useUserContent(userId, kind, params) {
  return useQuery({
    queryKey: ["admin", "user", userId, kind, params],

    queryFn: () => getUserContent(userId, kind, params),

    enabled: !!userId,

    placeholderData: keepPreviousData,

    ...OPTIONS,
  });
}

/** What isn't a list: overview, savings or split */
export function useUserView(userId, name) {
  return useQuery({
    queryKey: ["admin", "user", userId, name],

    queryFn: () => getUserView(userId, name),

    enabled: !!userId,

    ...OPTIONS,
  });
}
