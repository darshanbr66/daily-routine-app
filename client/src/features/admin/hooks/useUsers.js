import { useQuery } from "@tanstack/react-query";

import { getUsers } from "../api/admin.api";

export function useUsers() {
  return useQuery({
    queryKey: ["admin", "users"],

    queryFn: getUsers,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}