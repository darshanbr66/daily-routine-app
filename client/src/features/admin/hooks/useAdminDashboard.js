import { useQuery } from "@tanstack/react-query";

import { getDashboardStats } from "../api/admin.api";

export function useAdminDashboard() {
  return useQuery({
    queryKey: ["admin", "dashboard"],

    queryFn: getDashboardStats,

    staleTime: 1000 * 60 * 5,

    refetchOnWindowFocus: false,

    retry: 1,
  });
}