import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { getUsers } from "../api/admin.api";

export function useUsers(params) {
  return useQuery({
    queryKey: ["admin", "users", params],

    queryFn: () => getUsers(params),

    placeholderData: keepPreviousData,

    staleTime: 1000 * 60,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}
