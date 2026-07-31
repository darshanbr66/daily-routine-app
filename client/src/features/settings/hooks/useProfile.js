import { useQuery } from "@tanstack/react-query";

import { getProfile } from "../api/settings.api";

export function useProfile() {
  return useQuery({
    queryKey: ["profile"],

    queryFn: getProfile,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}