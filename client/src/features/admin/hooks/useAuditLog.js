import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { getAuditLog } from "../api/admin.api";

export const useAuditLog = (params) =>
  useQuery({
    queryKey: ["admin", "audit", params],
    queryFn: () => getAuditLog(params),
    placeholderData: keepPreviousData,
    retry: 1,
  });
