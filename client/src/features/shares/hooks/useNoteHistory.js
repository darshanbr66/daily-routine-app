import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import {
  getShareActivity,
  getShareVersion,
  getShareVersions,
} from "../api/share.api";

// Others' changes show up without a reload
const ACTIVITY_REFRESH_MS = 30_000;

export const historyKeys = {
  activity: (token) => ["shareActivity", token],
  versions: (token) => ["shareVersions", token],
  version: (token, revision) => ["shareVersion", token, revision],
};

export const useShareActivity = (token, enabled) =>
  useInfiniteQuery({
    queryKey: historyKeys.activity(token),
    queryFn: ({ pageParam }) =>
      getShareActivity({ token, cursor: pageParam }).then((r) => r.data),
    initialPageParam: null,
    getNextPageParam: (last) => last?.nextCursor ?? undefined,
    enabled: Boolean(token) && enabled,
    refetchInterval: ACTIVITY_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: false,
  });

export const useShareVersions = (token, enabled) =>
  useQuery({
    queryKey: historyKeys.versions(token),
    queryFn: () => getShareVersions(token).then((r) => r.data),
    enabled: Boolean(token) && enabled,
    retry: false,
  });

export const useShareVersion = (token, revision, enabled = true) =>
  useQuery({
    queryKey: historyKeys.version(token, revision),
    queryFn: () => getShareVersion({ token, revision }).then((r) => r.data),
    enabled: Boolean(token) && enabled && Number.isInteger(revision),
    // Archived versions never change; the current one is refetched
    // through invalidation after a save
    staleTime: Infinity,
    retry: false,
  });

/** After any change: refresh activity and the version list. */
export const useRefreshHistory = (token) => {
  const queryClient = useQueryClient();

  return () => {
    queryClient.invalidateQueries({ queryKey: historyKeys.activity(token) });
    queryClient.invalidateQueries({ queryKey: historyKeys.versions(token) });
    queryClient.invalidateQueries({ queryKey: ["shareVersion", token] });
  };
};
